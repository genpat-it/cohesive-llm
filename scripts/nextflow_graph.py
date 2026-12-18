"""Source-backed Nextflow extraction and trusted overlays for pinned Graphify.

The adapter never rewrites candidate workflows. Only reachable literal relative
imports are followed; source facts are separate from runtime/scientific verdicts.
"""
from __future__ import annotations

import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import re
import sys
import time

from tree_sitter import Language, Parser
import tree_sitter_nextflow

PROTOCOL = "nextflow-graph-experiment-v1"
FORBIDDEN = {".git", "node_modules", ".runtime", ".tools", ".izs", ".pi", "work"}
FLOW_METHODS = {"map", "flatMap", "filter", "join", "cross", "combine", "merge", "mix", "concat", "branch", "multiMap", "groupTuple", "collect", "toList", "toSortedList", "collectFile", "buffer", "collate", "flatten", "transpose", "first", "last", "reduce", "splitCsv", "splitFasta", "splitFastq", "unique", "until"}


def digest(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def editor_span(node, *, opaque_callbacks=False):
    if node is None or (node.has_error and not opaque_callbacks):
        return None
    span = {"start": node.start_byte, "end": node.end_byte, "type": node.type,
            "text": text(node)[:1600]}
    receiver = node
    selections = []
    while receiver.type == 'member_expression' and len(selections) < 3:
        prop = field(receiver, 'property')
        base = field(receiver, 'object')
        if prop is None or base is None or prop.type != 'identifier' or not any(c.type == '.' for c in receiver.children):
            break
        selections.insert(0, text(prop))
        receiver = base
    if selections and not is_workflow_pipe(unwrap_parentheses(receiver)):
        receiver = unwrap_parentheses(receiver)
    if selections and receiver.type == 'identifier':
        span['memberPath'] = [text(receiver), *selections]
    elif selections and (receiver.type in {'call_expression', 'command_expression'}
                         or is_workflow_pipe(unwrap_parentheses(receiver))):
        span['callSelection'] = {'start': receiver.start_byte, 'end': receiver.end_byte, 'names': selections}
    return span


def legacy_parameter_suffix(sibling, include):
    if (sibling is None or sibling.type != 'expression_statement' or sibling.has_error
            or sibling.start_point.row != include.end_point.row
            or sibling.start_point.column < include.end_point.column
            or sibling.named_child_count != 1):
        return False
    call = sibling.named_children[0]
    args = field(call, 'arguments')
    return (call.type == 'call_expression' and text(field(call, 'function')) == 'addParams'
            and args is not None and args.named_child_count
            and (all(arg.type == 'named_argument' for arg in args.named_children)
                 or args.named_child_count == 1 and args.named_children[0].type == 'map'))


def source_includes(root, editor):
    for node in root.named_children:
        if node.type == 'include_declaration':
            yield node
        elif editor and node.type == 'ERROR':
            # The strict grammar can wrap an intact v1 include when legacy
            # addParams follows on the same line. Recover only the literal
            # import, leaving the module settings and parse warning intact.
            for include in node.named_children:
                if include.type != 'include_declaration' or include.has_error:
                    continue
                sibling = include.next_named_sibling or (node.next_named_sibling if include.end_byte == node.end_byte else None)
                if legacy_parameter_suffix(sibling, include):
                    yield include


def project_module_suffix(node):
    if node is None or node.type != 'string' or node.named_child_count != 2:
        return None
    anchor, suffix = node.named_children
    if anchor.type == 'interpolation' and text(anchor) in {'$projectDir', '${projectDir}'} and suffix.type == 'string_content':
        path = text(suffix)
        if re.fullmatch(r'/[A-Za-z0-9_./-]+', path) and not path.startswith('//'):
            return path[1:]
    return None


def unwrap_parentheses(node):
    while node is not None and node.type == 'parenthesized_expression' and not node.has_error and node.named_child_count == 1:
        node = node.named_children[0]
    return node


def legacy_include_lines(root, parser):
    """Prove the parse gap is confined to recognized v1 include clauses."""
    sites = []
    for include in source_includes(root, True):
        if include.has_error or literal_string(field(include, 'source')) is None:
            continue
        sibling = include.next_named_sibling
        parent = include.parent
        if sibling is None and parent.is_error and include.end_byte == parent.end_byte:
            sibling = parent.next_named_sibling
        if legacy_parameter_suffix(sibling, include):
            sites.append(sibling)
    if not sites:
        return []
    projected = bytearray(root.text)
    for site in sites:
        for offset in range(site.start_byte - root.start_byte, site.end_byte - root.start_byte):
            if projected[offset] not in (10, 13):
                projected[offset] = 32
    # This projection is for diagnostic classification. Graph facts and spans
    # still come from the original tree and stored bytes.
    if parser.parse(bytes(projected)).root_node.has_error:
        return []
    return sorted({site.start_point.row + 1 for site in sites})


def editor_statement(node, owner):
    """Return a direct statement or output expression, never a conditional arm."""
    while node.parent and node.parent != owner and node.parent.type not in {"main_section", "block", "emit_section", "publish_section"}:
        node = node.parent
    if node.parent == owner or node.parent and node.parent.parent == owner:
        return node if node.type in {"expression_statement", "assignment", "variable_declaration", "workflow_emit", "workflow_publish"} else None
    return None


def direct_editor_statement(call, declaration):
    statement = editor_statement(call, declaration)
    parent = call.parent
    while parent is not None and parent != statement and parent != declaration:
        if parent.type in {"closure", "if_statement", "if_expression", "for_statement", "while_statement", "switch_statement"}:
            return None
        parent = parent.parent
    return statement


def is_workflow_pipe(node):
    return node.type == 'binary_expression' and any(c.type == '|' for c in node.children)


def workflow_pipes(declaration, callbacks):
    """Recognize only a single | in the workflow body. Ignore operators in user callbacks."""
    for expr in walk(declaration, callbacks):
        if not is_workflow_pipe(expr):
            continue
        statement = direct_editor_statement(expr, declaration)
        if statement is None:
            # Callback bodies use ordinary scalar expressions. Outside a
            # callback, flag unsupported control flow without guessing an edge.
            parent = expr.parent
            while parent and parent != declaration and parent.type != 'closure':
                parent = parent.parent
            if parent != declaration:
                continue
        left, right = field(expr, 'left'), field(expr, 'right')
        if not left or not right or expr.has_error:
            continue
        # A scalar bitwise expression is not a workflow connection.
        inner = unwrap_parentheses(left)
        if inner.type in {'integer_literal', 'float_literal', 'boolean_literal', 'string'}:
            continue
        if not is_workflow_pipe(inner):
            left = inner
        # Keep the entire expression as the result, but the RHS as the source
        # anchor. An outer pipe or assignment refers to the former by byte range.
        end = expr
        while end.parent and end.parent.type == 'parenthesized_expression' and unwrap_parentheses(end.parent) == expr:
            end = end.parent
        rhs = unwrap_parentheses(right)
        function = rhs if rhs.type == 'identifier' else field(rhs, 'function')
        supported = (statement is not None and rhs.type in {'identifier', 'call_expression', 'command_expression'}
                     and function is not None and function.type == 'identifier')
        yield rhs, statement, editor_span(left), end, supported


def editor_local_chain(closure):
    """Expose one proven parameter-to-result chain, never evaluate a closure."""
    def children(node):
        return [c for c in node.named_children if c.type not in {'comment', 'line_comment', 'block_comment'}] if node else []

    def statements(block):
        return [c for c in children(block) if c.type != 'parameters']

    def literal(node):
        if node is None:
            return False
        if node.type == 'list':
            return all(literal(c) for c in children(node))
        return literal_string(node) is not None or node.type in {'integer_literal', 'boolean_literal'}

    params = children(field(closure, 'parameters'))
    body = statements(closure)
    if (closure.has_error or len(params) != 1 or text(params[0]) != text(field(params[0], 'name'))
            or len(body) != 1 or body[0].type != 'expression_statement' or len(children(body[0])) != 1):
        return None
    parameter = text(params[0])
    expr = children(body[0])[0]
    stages = []
    while expr.type == 'call_expression' and len(stages) < 24:
        method = field(expr, 'function')
        receiver = field(method, 'object')
        if not receiver or not any(c.type == '.' for c in method.children):
            return None
        name = leaf_name(method)
        args = children(field(expr, 'arguments'))
        callback = field(expr, 'closure')
        stages.append([expr.start_byte, expr.end_byte])
        if name == 'splitCsv':
            if callback or any(arg.type != 'named_argument' or not literal(field(arg, 'value')) for arg in args):
                return None
        elif name == 'combine':
            # Only a self-contained literal factory can add a second stream here.
            if callback or len(args) != 1 or args[0].type != 'call_expression':
                return None
            factory = args[0]
            values = children(field(factory, 'arguments'))
            if (not re.fullmatch(r'(?:Channel|channel)\.(?:from|fromList)', text(field(factory, 'function')))
                    or field(factory, 'closure') or len(values) != 1 or values[0].type != 'list' or not literal(values[0])):
                return None
            stages.append([factory.start_byte, factory.end_byte])
        elif name in {'map', 'flatMap', 'filter'}:
            # Do not draw a unary operator if its callback captures other streams.
            actions = statements(callback)
            if args or len(actions) != 1 or actions[0].type != 'expression_statement':
                return None
            names = {text(p) for p in children(field(callback, 'parameters'))} or {'it'}
            for item in walk(actions[0]):
                if item.type in {'call_expression', 'command_expression', 'closure', 'assignment'}:
                    return None
                if item.type == 'identifier' and text(item) not in names:
                    parent = item.parent
                    if not ((parent.type == 'member_expression' and field(parent, 'property') == item)
                            or (parent.type == 'map_entry' and field(parent, 'key') == item)):
                        return None
        else:
            return None
        expr = receiver
    if not stages or expr.type != 'identifier' or text(expr) != parameter:
        return None
    return {'parameter': parameter, 'stages': stages}


def editor_call(call, declaration, opaque_callbacks):
    function = field(call, "function")
    receiver = field(function, "object") if function.type == "member_expression" else None
    method = field(function, "property") if receiver else function
    args = field(call, "arguments")
    closure = field(call, "closure")
    statement = direct_editor_statement(call, declaration)
    direct_value = None
    name = None
    set_name = None
    if statement is not None:
        direct_value = field(statement, 'right') if statement.type == 'assignment' else field(statement, 'value')
        if statement.type == 'expression_statement' and statement.named_child_count == 1:
            direct_value = statement.named_children[0]
        lhs = field(statement, 'left') if statement.type == 'assignment' else field(statement, 'name')
        if lhs is not None and lhs.type == 'destructuring_pattern' and text(method) in {'multiMap', 'branch'}:
            direct_value = unwrap_parentheses(direct_value)
        if direct_value == call and lhs is not None and lhs.type == 'identifier':
            name = text(lhs)
        if (direct_value == call and statement.type in {'expression_statement', 'assignment', 'variable_declaration'} and receiver is not None
                and text(method) == 'set' and closure is not None and (args is None or not args.named_children)):
            body = [child for child in closure.named_children if child.type not in {'comment', 'line_comment', 'block_comment'}]
            if len(body) == 1 and body[0].type == 'expression_statement' and body[0].named_child_count == 1:
                target = body[0].named_children[0]
                if target.type == 'identifier':
                    name = set_name = text(target)
    arguments = []
    if args is not None:
        for item in args.named_children:
            if item.type in {"comment", "line_comment", "block_comment"}:
                continue
            argument = editor_span(item)
            if argument and item.type == 'named_argument':
                argument['key'] = text(field(item, 'name'))
                argument['value'] = editor_span(field(item, 'value'))
            # Keep the whole list as the source site. Its only identifier, when
            # present, can supply a data dependency for a channel factory.
            if (argument and item.type == 'list' and receiver is not None
                    and text(receiver) in {'Channel', 'channel'} and text(method) in {'from', 'fromList'}):
                values = [child for child in item.named_children
                          if child.type not in {'comment', 'line_comment', 'block_comment'}]
                if len(values) == 1 and values[0].type == 'identifier':
                    argument['singleListItem'] = editor_span(values[0])
            arguments.append(argument)
    property_access = bool(receiver and all(c.type not in {'?.', '*.'} for c in function.children))
    callback_literals = []
    projection = False
    if closure is not None and not closure.has_error:
        bodies = [child for child in closure.named_children if child.type == 'expression_statement']
        clauses = [child for child in closure.named_children if child.type == 'labeled_statement']
        for body in bodies + clauses:
            expr = body.named_children[-1] if body.named_children else None
            if expr is not None and expr.type == 'expression_statement' and expr.named_child_count == 1:
                expr = expr.named_children[0]
            if expr is not None and expr.type == 'binary_expression':
                right = field(expr, 'right')
                if right is not None and right.type in {'integer_literal', 'float_literal', 'boolean_literal', 'null_literal', 'string'}:
                    callback_literals.append({'label': text(field(body, 'label')) or 'Predicate value', 'span': editor_span(right)})
            if len(bodies) == 1 and not clauses and expr is not None and expr.type in {'identifier','member_expression','subscript_expression'}:
                projection = bool(re.fullmatch(r'[A-Za-z_]\w*(?:\.[A-Za-z_]\w*|\[\d+\])?', text(expr)))
    return {"receiver": editor_span(receiver, opaque_callbacks=bool(opaque_callbacks)), "method": editor_span(method), "args": arguments,
            "method_line": method.start_point.row + 1 if method is not None else None,
            "argumentList": editor_span(args), "closure": editor_span(closure, opaque_callbacks=bool(opaque_callbacks)),
            "statement": editor_span(statement, opaque_callbacks=bool(opaque_callbacks)), "direct": direct_value == call,
            "binding": name, "normalAccess": property_access, "callback_literals": callback_literals,
            "set_name": set_name, "set_line": method.start_point.row + 1 if set_name else None,
            "simple_projection": projection,
            "standalone": bool(direct_value == call and statement is not None and statement.type == 'expression_statement')}


def walk(node, opaque_callbacks=()):
    yield node
    if node not in opaque_callbacks:
        for child in node.named_children:
            yield from walk(child, opaque_callbacks)


def parse_gaps(node):
    if node.is_error or node.is_missing:
        yield node
    elif node.has_error:
        for child in node.children:
            yield from parse_gaps(child)


def bounded_workflow_callbacks(declaration, parser):
    """Keep the original outer CST only if masking callbacks proves the same boundaries."""
    callbacks = set()
    for gap in parse_gaps(declaration):
        closure = gap.parent
        while closure is not None and closure != declaration:
            call = closure.parent
            fn = field(call, 'function')
            if (closure.type == 'closure' and field(call, 'closure') == closure
                    and fn is not None and fn.type == 'member_expression'
                    and leaf_name(fn) in FLOW_METHODS - {'branch', 'multiMap'}
                    and direct_editor_statement(call, declaration) is not None):
                break
            closure = call
        if closure is None or closure == declaration:
            return ()
        braces = closure.children
        if (len(braces) < 2 or braces[0].type != '{' or braces[-1].type != '}'
                or braces[0].is_missing or braces[-1].is_missing
                or not braces[0].end_byte <= gap.start_byte <= gap.end_byte <= braces[-1].start_byte):
            return ()
        callbacks.add(closure)
    if not callbacks:
        return ()

    start = declaration.start_byte
    masked = bytearray(declaration.text)
    ranges = {(callback.start_byte - start, callback.end_byte - start) for callback in callbacks}
    for first, last in ranges:
        for index in range(first + 1, last - 1):
            if masked[index] not in (10, 13):
                masked[index] = 32
    parsed = parser.parse(bytes(masked)).root_node
    if parsed.has_error or parsed.named_child_count != 1:
        return ()

    def same_outer_tree(original, projected):
        span = (original.start_byte - start, original.end_byte - start)
        if original.type != projected.type or span != (projected.start_byte, projected.end_byte):
            return False
        if span in ranges:
            return original.type == 'closure'
        return len(original.children) == len(projected.children) and all(
            same_outer_tree(a, b) for a, b in zip(original.children, projected.children))

    return callbacks if same_outer_tree(declaration, parsed.named_children[0]) else ()


def parse_issue(root):
    """Describe the first unresolved token and whether all gaps are in helper bodies."""
    where = None
    helper_bodies_only = True
    pending = [root]
    while pending:
        node = pending.pop()
        if node.is_error or node.is_missing:
            if where is None:
                where = node.start_point
            owner = node.parent
            while owner is not None and owner.type != 'function_definition':
                owner = owner.parent
            body = field(owner, 'body')
            if (owner is None or owner.parent != root or body is None
                    or not body.start_byte < node.start_byte or node.end_byte > body.end_byte):
                helper_bodies_only = False
        elif node.has_error:
            pending.extend(reversed(node.children))
    if where is None:
        return {}
    return {'line': where.row + 1, 'legacyHelperBodiesOnly': helper_bodies_only}


def field(node, name):
    return node.child_by_field_name(name) if node is not None else None


def text(node):
    return node.text.decode("utf-8") if node is not None else ""


def leaf_name(node):
    if node is None:
        return ""
    return text(field(node, "property")) if node.type == "member_expression" else text(node)


def literal_string(node):
    if node is None or node.type != "string" or any(c.type != "string_content" for c in node.named_children):
        return None
    return "".join(text(c) for c in node.named_children)


def syntax_shape(node, depth=0):
    """Describe literal projection syntax, never infer runtime element types."""
    if node is None:
        return {"kind": "unknown"}
    if depth >= 5:
        return {"kind": "truncated", "reason": "Projection nesting limit; inspect source"}
    if node.type == "list":
        return {"kind": "list_literal", "items": [syntax_shape(c, depth + 1) for c in node.named_children[:12]], "truncated": len(node.named_children) > 12}
    if node.type == "map":
        return {"kind": "map_literal", "fields": {text(field(c, "key")): syntax_shape(field(c, "value"), depth + 1) for c in node.named_children[:12]}, "truncated": len(node.named_children) > 12}
    if node.type == "identifier":
        return {"kind": "symbol", "expression": text(node)}
    return {"kind": "expression", "expression": text(node)[:250]}


def closure_projection(call):
    closure = field(call, "closure")
    if closure is None or closure.has_error:
        return None
    statements = [c for c in closure.named_children if c.type != "parameters"]
    if not statements:
        return None
    last = statements[-1]
    if last.type in {"expression_statement", "return_statement"} and last.named_children:
        last = last.named_children[0]
    if last.type not in {"list", "map"}:
        return None
    return {"scope": "literal source syntax, not a proven runtime shape", **syntax_shape(last)}


def diagnostic_literals(declaration):
    """Literal prefixes of actual source error operations, never comments or shell strings."""
    sites = []
    if declaration.type not in {"function_definition", "workflow_definition"}:
        return sites, 0
    for node in walk(declaration):
        operation = text(field(node, 'function')) if node.type in {'call_expression', 'command_expression'} else None
        if operation not in {'exit', 'error'} and node.type != 'throw_statement':
            continue
        parent = node.parent
        while parent is not None and parent != declaration and parent.type != 'catch_clause':
            parent = parent.parent
        in_catch = parent is not None and parent.type == 'catch_clause'
        for literal in walk(node):
            if literal.type != 'string':
                continue
            prefix = ''
            for child in literal.named_children:
                if child.type != 'string_content':
                    break
                prefix += text(child)
            prefix = prefix.strip()
            if len(prefix) < 8 or len(prefix.split()) < 2:
                continue
            sites.append(dict(prefix=prefix[:300], prefixTruncated=len(prefix) > 300, operation=operation or 'throw', line=node.start_point.row + 1, expression=text(node)[:500], inCatch=in_catch))
    return sites[:16], max(0, len(sites) - 16)


class NextflowGraph:
    def __init__(self, root: str | Path, structure_only=False):
        self.root = Path(root).resolve(strict=True)
        self.structure_only = structure_only
        self.parser = Parser(Language(tree_sitter_nextflow.language()))
        self.parse_cache = {}
        self.graph_cache = None
        self.overlay_cache = None
        self.grammar_version = importlib.metadata.version("tree-sitter-nextflow")
        binary = next(Path(tree_sitter_nextflow.__file__).parent.glob("_binding*.so"))
        self.grammar_hash = digest(binary.read_bytes())
        self.graphify_code_hash = None
        self.graphify_query_hash = None
        if not structure_only:
            import graphify.build
            self.graphify_code_hash = digest(Path(graphify.build.__file__).read_bytes())
            import graphify.serve
            self.graphify_query_hash = digest(Path(graphify.serve.__file__).read_bytes())
        self.adapter_hash = digest(Path(__file__).read_bytes())

    def safe_file(self, relative: str):
        requested = Path(relative)
        if requested.is_absolute() or ".." in requested.parts:
            raise ValueError("Entry paths must be root-relative without parent traversal")
        if any(p in FORBIDDEN for p in requested.parts) or any(a == "data" and b == "private" for a, b in zip(requested.parts, requested.parts[1:])):
            raise ValueError("Private or generated paths are not indexed")
        result = (self.root / requested).resolve(strict=True)
        result.relative_to(self.root)
        if result.suffix != ".nf" or not result.is_file():
            raise ValueError("Only Nextflow source files are indexed")
        # Resolve first, then inspect the canonical relative path too: a symlink
        # cannot turn an allowed spelling into a private/generated destination.
        canonical = result.relative_to(self.root)
        if any(p in FORBIDDEN for p in canonical.parts) or any(a == "data" and b == "private" for a, b in zip(canonical.parts, canonical.parts[1:])):
            raise ValueError("Private or generated paths are not indexed")
        return result

    def parse(self, path):
        raw = path.read_bytes()
        if len(raw) > 2_000_000:
            raise ValueError("Source exceeds parser limit")
        sha = digest(raw)
        cached = self.parse_cache.get(path)
        if cached and cached[0] == sha:
            return cached[1], False
        tree = self.parser.parse(raw)
        parsed = {"path": path, "relative": path.relative_to(self.root).as_posix(), "sha256": sha, "tree": tree}
        self.parse_cache[path] = (sha, parsed)
        return parsed, True

    def index(self, entry="main.nf", editor=False, legacy_editor=False):
        started = time.perf_counter()
        files, imports, issues = {}, {}, []
        parsed_count = 0

        def visit(path):
            nonlocal parsed_count
            if path in files:
                return
            if len(files) >= 250:
                raise ValueError("Select a smaller reachable source graph (250 files maximum)")
            parsed, changed = self.parse(path)
            parsed_count += changed
            files[path] = parsed
            for declaration in source_includes(parsed["tree"].root_node, editor):
                source = field(declaration, "source") if not declaration.has_error else None
                module = literal_string(source)
                anchored = project_module_suffix(source) if legacy_editor else None
                if anchored and any(text(field(item, 'left') or field(item, 'name')) == 'projectDir'
                                    for item in parsed["tree"].root_node.named_children
                                    if item.start_byte < declaration.start_byte and item.type in {'assignment', 'variable_declaration'}):
                    anchored = None
                target = None
                if anchored or module and module.startswith("."):
                    base = self.root / anchored if anchored else path.parent / module
                    for candidate in [base, Path(str(base) + ".nf"), base / "main.nf"]:
                        try:
                            rel = candidate.resolve().relative_to(self.root).as_posix()
                            target = self.safe_file(rel)
                            break
                        except (ValueError, FileNotFoundError, OSError):
                            pass
                imports[(path, declaration.start_byte)] = target
                if target is not None:
                    visit(target)
                else:
                    issues.append({"kind": "unresolved_import", "file": parsed["relative"], "line": declaration.start_point.row + 1, "module": text(source) if anchored else module, "detail": "Dynamic, external or unavailable import; no target guessed"})

        visit(self.safe_file(entry))
        fingerprint = digest(json.dumps([PROTOCOL, self.adapter_hash, self.grammar_hash, self.graphify_code_hash, self.graphify_query_hash, *(["editor", legacy_editor] if editor else []), [(p["relative"], p["sha256"]) for p in sorted(files.values(), key=lambda p: p["relative"])]]).encode())
        if self.graph_cache and self.graph_cache[0] == fingerprint:
            return self.graph_cache[1], {"fingerprint": fingerprint, "parsedFiles": parsed_count, "reachableFiles": len(files), "cacheHit": True, "elapsedMs": round((time.perf_counter() - started) * 1000, 3)}
        nodes, edges, node_ids, edge_keys = [], [], set(), set()

        def evidence(parsed, node):
            return {"source_file": parsed["relative"], "source_location": f"L{node.start_point.row + 1}-L{node.end_point.row + 1}", "source_sha256": parsed["sha256"], "start_byte": node.start_byte, "end_byte": node.end_byte}

        def add_node(parsed, node, kind, label, identity, **metadata):
            nid = "nf_" + digest((parsed["relative"] + "\0" + kind + "\0" + identity).encode())[:24]
            if nid not in node_ids:
                node_ids.add(nid)
                nodes.append({"id": nid, "label": label, "type": kind, "file_type": "code", "_origin": "ast", "confidence": "AMBIGUOUS" if node.has_error else "EXTRACTED", **evidence(parsed, node), **metadata})
            return nid

        def edge(parsed, node, src, dst, relation, confidence="EXTRACTED"):
            key = (src, dst, relation, node.start_byte)
            if key not in edge_keys:
                edge_keys.add(key)
                edges.append({"source": src, "target": dst, "relation": relation, "confidence": confidence, "_origin": "ast", **evidence(parsed, node)})

        declarations, declarations_by_name, ports, field_writes = {}, {}, {}, {}
        recovered_callbacks = {}
        for path, parsed in files.items():
            root = parsed["tree"].root_node
            file_id = add_node(parsed, root, "file", parsed["relative"], "file")
            bounded = {}
            if root.has_error:
                if legacy_editor:
                    for declaration in root.named_children:
                        if declaration.type == 'workflow_definition' and declaration.has_error:
                            callbacks = bounded_workflow_callbacks(declaration, self.parser)
                            if callbacks:
                                bounded[declaration.start_byte] = callbacks
                extra = parse_issue(root) if editor else {}
                sites = legacy_include_lines(root, self.parser) if legacy_editor and not extra.get('legacyHelperBodiesOnly') else []
                if sites:
                    extra['legacyIncludeLines'] = sites
                opaque = [callback for callbacks in bounded.values() for callback in callbacks]
                bounded_only = opaque and all(any(callback.start_byte < gap.start_byte and gap.end_byte < callback.end_byte
                                                  for callback in opaque) for gap in parse_gaps(root))
                detail = ("Connections outside the callback are source-backed. Open Code for the callback; its behavior needs Nextflow."
                          if bounded_only else "Unresolved syntax remains; native Nextflow remains authoritative")
                issues.append({"kind": "partial_parse", "file": parsed["relative"], "detail": detail, **extra})
            for declaration in root.named_children:
                if declaration.type not in {"workflow_definition", "process_definition", "function_definition"}:
                    continue
                callbacks = bounded.get(declaration.start_byte, ())
                name = text(field(declaration, "name")) or "<entry>"
                params = field(declaration, "parameters")
                signature = text(params) if params else ""
                import re
                metadata_fields = sorted(set(re.findall(r'\bmeta\.([A-Za-z_]\w*)', text(declaration)))) if declaration.type == 'process_definition' else []
                error_sites, omitted_error_sites = ([], 0) if callbacks else diagnostic_literals(declaration)
                nid = add_node(parsed, declaration, declaration.type, name, f"{name}:{declaration.start_byte}", signature=signature, summary=text(declaration)[:1000], metadata_fields=metadata_fields, diagnostic_literals=error_sites, diagnostic_literals_omitted=omitted_error_sites,
                               **({'editor_callback_source_only': True} if callbacks else {}))
                if callbacks:
                    recovered_callbacks[nid] = callbacks
                declarations[(path, declaration.start_byte)] = (nid, declaration)
                declarations_by_name.setdefault((path, name), []).append(nid)
                edge(parsed, declaration, file_id, nid, "defines")
                for section in declaration.named_children:
                    if section.type not in {"take_section", "emit_section", "input_section", "output_section"} and not (editor and section.type == "publish_section"):
                        continue
                    for ordinal, item in enumerate(section.named_children):
                        if item.type in {'comment', 'line_comment', 'block_comment'}:
                            continue
                        port_name = text(field(item, "name"))
                        if section.type in {"input_section", "output_section"}:
                            # Legacy DSL2 permits directives after output:. The
                            # strict grammar groups them as expression statements;
                            # publishDir/afterScript are not unnamed output ports.
                            expr = item.named_children[0] if item.named_children else item
                            io_name = text(field(expr, 'function'))
                            if io_name not in {'tuple', 'path', 'file', 'val', 'env', 'each', 'stdin', 'stdout', 'eval'} and text(expr) not in {'stdin', 'stdout'}:
                                continue
                            emits = [n for n in walk(item) if n.type == "named_argument" and text(field(n, "name")) == "emit"]
                            port_name = text(field(emits[0], "value")) if emits else str(ordinal)
                        port_name = port_name or text(item)
                        kind = "take" if section.type in {"take_section", "input_section"} else "publish" if section.type == 'publish_section' else "emit"
                        extras = {"editor_value": editor_span(field(item, 'value') or field(item, 'name'), opaque_callbacks=bool(callbacks)), "editor_owner": nid} if editor else {}
                        position = item.start_byte if editor else ordinal
                        pid = add_node(parsed, item, kind, f"{name}.{port_name}", f"{nid}:{kind}:{position}", port_name=port_name, contract=text(item)[:1500], summary=f"{kind}: {text(item)[:700]}", **extras)
                        ports[(nid, kind, port_name)] = pid
                        edge(parsed, item, nid, pid, {"take": "takes", "emit": "emits", "publish": "publishes"}[kind])
                if declaration.type == "function_definition" and not declaration.has_error:
                    returned = set()
                    for statement in walk(declaration):
                        if statement.type != "return_statement" or not statement.named_children:
                            continue
                        parent = statement.parent
                        while parent is not None and parent != declaration and parent.type != "closure":
                            parent = parent.parent
                        if parent == declaration:
                            returned.add(text(statement.named_children[0]))
                    for assignment in walk(declaration):
                        if assignment.type != "assignment" or assignment.has_error:
                            continue
                        left = field(assignment, "left")
                        if left is None or left.type != "member_expression":
                            continue
                        obj, prop = text(field(left, "object")), text(field(left, "property"))
                        # This is evidence of a returned field's source recipe,
                        # not execution or a proof that every branch sets it.
                        if obj in returned:
                            fid = add_node(parsed, assignment, "returned_field", f"{name}.{prop}", f"{nid}:{assignment.start_byte}", summary=text(assignment)[:800], field_name=prop, confidence="INFERRED", provenance_rule="Field write matched to an explicit returned variable name; branch/scope/runtime behavior is not proven")
                            field_writes.setdefault((nid, prop), []).append(fid)
                            edge(parsed, assignment, nid, fid, "sets_returned_field", "INFERRED")

        aliases, import_sites, imports_to_resolve = {}, {}, []
        for path, parsed in files.items():
            for declaration in source_includes(parsed["tree"].root_node, editor):
                target = imports[(path, declaration.start_byte)]
                for item in declaration.named_children:
                    if item.type != "include_item":
                        continue
                    name, alias = text(field(item, "name")), text(field(item, "alias"))
                    local = alias or name
                    import_sites.setdefault((path, local), []).append((target, name))
                    imports_to_resolve.append((path, parsed, declaration, item, target, name, local))

        def exported_definitions(path, name):
            seen = set()
            while path is not None:
                key = (path, name)
                if key in seen:
                    return None
                seen.add(key)
                direct = declarations_by_name.get(key, [])
                if direct or not legacy_editor:
                    return direct
                sources = import_sites.get(key, [])
                if len(sources) != 1:
                    return None if sources else []
                path, name = sources[0]
            return []

        for path, parsed, declaration, item, target, name, local in imports_to_resolve:
            source = field(declaration, 'source')
            module = literal_string(source)
            if editor and module is None and source is not None:
                module = text(source)
            matches = exported_definitions(target, name)
            iid = add_node(parsed, item, "import", local, str(item.start_byte), imported_name=name, summary=f"{local} imports {name} from {module}")
            if matches is not None and len(matches) == 1:
                aliases.setdefault((path, local), []).append(matches[0])
                edge(parsed, item, iid, matches[0], "aliases")
            else:
                issue = {"kind": "unresolved_symbol", "file": parsed["relative"], "symbol": local, "candidates": len(matches or [])}
                if editor:
                    issue.update(line=item.start_point.row + 1, module=module, detail=(
                        f"Cannot resolve import {local} from {module}: "
                        + ("multiple or circular declarations" if matches is None or len(matches) > 1 else "no matching declaration")))
                issues.append(issue)

        def resolve_symbol(path, name):
            choices = declarations_by_name.get((path, name), []) + aliases.get((path, name), [])
            return choices[0] if len(choices) == 1 else None

        for (path, _), (owner, declaration) in declarations.items():
            parsed = files[path]
            callbacks = recovered_callbacks.get(owner, ())
            if declaration.has_error and not callbacks:
                continue
            bindings = {name: pid for (decl, kind, name), pid in ports.items() if decl == owner and kind == "take"}
            scope_names = set(bindings)
            for section in declaration.named_children:
                if section.type not in {'main_section', 'block'}:
                    continue
                for statement in section.named_children:
                    lhs = field(statement, 'left') if statement.type == 'assignment' else field(statement, 'name') if statement.type == 'variable_declaration' else None
                    if lhs:
                        scope_names.update(text(n) for n in walk(lhs) if n.type == 'identifier')
            call_ids = {}
            pipes = {}
            if editor and declaration.type == 'workflow_definition':
                for rhs, statement, left, result, supported in workflow_pipes(declaration, callbacks):
                    if not supported:
                        issues.append(dict(kind='unresolved_pipe', file=parsed['relative'], line=rhs.start_point.row + 1,
                                           detail='Cannot resolve this pipe target. Inspect its expression in Code.' if statement is not None
                                           else 'Cannot trace a pipe inside this control flow. Inspect the condition in Code.'))
                    pipes[(rhs.start_byte, rhs.end_byte)] = (statement, left, result, supported)
            for call in walk(declaration, callbacks):
                pipe = pipes.get((call.start_byte, call.end_byte)) if pipes else None
                if pipe and not pipe[3]:
                    continue
                bare = pipe and call.type == 'identifier'
                if not bare and (call.type not in {"call_expression", "command_expression"} or (call.has_error and not callbacks)):
                    continue
                fn = call if bare else field(call, "function")
                if fn is None:
                    continue
                label = leaf_name(fn)
                target = resolve_symbol(path, text(fn)) if fn.type == 'identifier' else None
                target_kind = next((n['type'] for n in nodes if n['id'] == target), None) if target else None
                local_names = {text(field(n, 'name')) for n in walk(call, callbacks) if n.type in {'parameter', 'variable_declaration'}}
                def binding_reference(node):
                    if node.type != 'identifier' or text(node) not in scope_names or text(node) in local_names:
                        return False
                    parent = node.parent
                    return not parent or not ((parent.type == 'member_expression' and field(parent, 'property') == node) or (parent.type == 'labeled_statement' and field(parent, 'label') == node) or (parent.type == 'named_argument' and field(parent, 'name') == node) or (parent.type == 'map_entry' and field(parent, 'key') == node))
                syntactic_inputs = sorted({text(n) for n in walk(call, callbacks) if binding_reference(n)})
                receiver = field(fn, 'object') if fn.type == 'member_expression' else None
                dataflow_candidate = target_kind in {'workflow_definition', 'process_definition'} or bool(receiver and any(binding_reference(n) or n.type == 'identifier' and text(n) in {'channel', 'Channel'} for n in walk(receiver, callbacks)))
                arguments = field(call, 'arguments')
                named_arguments = [dict(name=text(field(a, 'name')), value=text(field(a, 'value')), syntax=field(a, 'value').type if field(a, 'value') else None) for a in arguments.named_children if a.type == 'named_argument'] if arguments else []
                closure = field(call, 'closure')
                labeled = [n for n in closure.named_children if n.type == 'labeled_statement'] if closure and closure not in callbacks else []
                closure_labels = [dict(name=text(field(n, 'label')), position=i, source_location=f'L{n.start_point.row + 1}-L{n.end_point.row + 1}', source=text(n)[:500]) for i, n in enumerate(labeled)]
                clauses = labeled if label in {'branch', 'multiMap'} else []
                branch_labels = closure_labels if clauses else []
                # Only the last stage of an assigned pipe owns the variable.
                # Earlier stages must remain connected by the original spans.
                value = pipe[2] if pipe else call
                if editor and not pipe and label in {'multiMap', 'branch'}:
                    while value.parent and value.parent.type == 'parenthesized_expression' and unwrap_parentheses(value.parent) == call:
                        value = value.parent
                parent = value.parent
                lhs = field(parent, 'left') if parent and parent.type == 'assignment' and field(parent, 'right') == value else field(parent, 'name') if parent and parent.type == 'variable_declaration' and field(parent, 'value') == value else None
                destructured = [text(n) for n in lhs.named_children if n.type == 'identifier'] if lhs and lhs.type == 'destructuring_pattern' else []
                cid = add_node(parsed, call, "call", label, f"{owner}:{call.start_byte}:{call.end_byte}", expression=text(call)[:1000], summary=text(call)[:700], projection_syntax=closure_projection(call), named_arguments=named_arguments, branch_labels=branch_labels, closure_labels=closure_labels, destructured_outputs=destructured, syntactic_inputs=syntactic_inputs, dataflow_candidate=dataflow_candidate, resolved_kind=target_kind)
                if editor and declaration.type == 'workflow_definition':
                    attrs = {'method': editor_span(call), 'method_line': call.start_point.row + 1, 'args': []} if bare else editor_call(call, declaration, callbacks)
                    # A single parenthesized name is parsed as an expression,
                    # unlike (a, b). The editor must verify output arity before
                    # treating it as a positional component binding.
                    if (attrs.get('direct') and target_kind in {'workflow_definition', 'process_definition'}
                            and lhs and lhs.type == 'parenthesized_expression' and lhs.named_child_count == 1
                            and lhs.named_children[0].type == 'identifier'):
                        alias = text(lhs.named_children[0])
                        attrs.update(editor_single_alias=alias, destructured_outputs=[alias])
                    if pipe:
                        statement, left, result, _ = pipe
                        attrs.update(pipe_input=left, pipe_result=editor_span(result), pipe_shadowed=label in scope_names,
                                     binding=text(lhs) if lhs is not None and lhs.type == 'identifier' else None,
                                     statement=editor_span(statement), direct=False, normalAccess=False)
                        if label == 'set' and closure is not None:
                            body = [c for c in closure.named_children if c.type == 'expression_statement']
                            if len(body) == 1 and body[0].named_child_count == 1 and body[0].named_children[0].type == 'identifier':
                                attrs.update(set_name=text(body[0].named_children[0]), set_line=call.start_point.row + 1)
                    nodes[-1].update(attrs, editor_owner=owner)
                for i, clause in enumerate(clauses):
                    branch = add_node(parsed, clause, 'branch_label', branch_labels[i]['name'], f'{owner}:{call.start_byte}:branch:{i}', ordinal=i, operator=label, summary=text(clause)[:700])
                    edge(parsed, clause, cid, branch, 'declares_label')
                call_ids[(call.start_byte, call.end_byte)] = cid
                edge(parsed, call, owner, cid, "contains_call")
                if target:
                    edge(parsed, call, cid, target, "calls")
                    args = field(call, "arguments")
                    if target_kind in {"workflow_definition", "process_definition"} and args and any(c.type == "named_argument" for c in args.named_children):
                        issues.append({"kind": "map_call_argument", "file": parsed["relative"], "line": call.start_point.row + 1, "symbol": text(fn), "detail": "Named arguments form a map; they do not bind DSL2 takes by name. Check the actual input contract with native execution."})
            # The CST walk visits the outer chained call first. Resolve receiver
            # links only after every call node exists, preserving chain order.
            for call in walk(declaration, callbacks):
                if call.type not in {"call_expression", "command_expression"}:
                    continue
                fn = field(call, "function")
                receiver = field(fn, "object") if fn is not None and fn.type == "member_expression" else None
                if receiver and receiver.type in {"call_expression", "command_expression"}:
                    rid, cid = call_ids.get((receiver.start_byte, receiver.end_byte)), call_ids.get((call.start_byte, call.end_byte))
                    if rid and cid:
                        edge(parsed, call, rid, cid, "syntactic_receiver")
            called_bindings = {}
            for section in declaration.named_children:
                if section.type not in {"main_section", "block"}:
                    continue
                for assignment in section.named_children:
                    if assignment.type not in {"assignment", "variable_declaration"} or (assignment.has_error and not callbacks):
                        continue
                    lhs = field(assignment, "left") if assignment.type == "assignment" else field(assignment, "name")
                    rhs = field(assignment, "right") if assignment.type == "assignment" else field(assignment, "value")
                    if lhs is None or lhs.type != "identifier" or rhs is None:
                        continue
                    bound_inside = {text(field(n, "name")) for n in walk(rhs, callbacks) if n.type in {"parameter", "variable_declaration"}}
                    bid = add_node(parsed, assignment, "binding", f"{text(field(declaration, 'name')) or '<entry>'}.{text(lhs)}", f"{owner}:{assignment.start_byte}", expression=text(rhs)[:1500], summary=text(assignment)[:1000])
                    edge(parsed, assignment, owner, bid, "defines_binding")
                    for item in walk(rhs, callbacks):
                        if item.type == "identifier" and text(item) not in bound_inside and text(item) in bindings:
                            parent = item.parent
                            if parent and ((parent.type == "member_expression" and field(parent, "property") == item) or (parent.type in {"map_entry", "named_argument"} and field(parent, "key" if parent.type == "map_entry" else "name") == item)):
                                continue
                            edge(parsed, item, bindings[text(item)], bid, "source_dependency")
                        if item.type in {"call_expression", "command_expression"}:
                            cid = call_ids.get((item.start_byte, item.end_byte))
                            if cid:
                                edge(parsed, item, cid, bid, "occurs_in_value_expression")
                        if item.type == "member_expression":
                            obj = field(item, "object")
                            target = None
                            if obj and obj.type == "call_expression":
                                target = resolve_symbol(path, text(field(obj, "function")))
                                for fid in field_writes.get((target, text(field(item, "property"))), []):
                                    edge(parsed, item, fid, bid, "references_returned_field", "INFERRED")
                            elif obj and obj.type == "identifier":
                                target = called_bindings.get(text(obj))
                            elif obj and obj.type == "member_expression" and text(field(obj, "property")) == "out":
                                base = text(field(obj, "object"))
                                target = resolve_symbol(path, base) or called_bindings.get(base)
                            port = ports.get((target, "emit", text(field(item, "property"))))
                            if port:
                                edge(parsed, item, port, bid, "reads_port")
                    bindings[text(lhs)] = bid
                    if rhs.type == "call_expression":
                        target = resolve_symbol(path, text(field(rhs, "function")))
                        if target:
                            called_bindings[text(lhs)] = target
            for section in declaration.named_children:
                if section.type == "emit_section":
                    for emit in section.named_children:
                        name = text(field(emit, "name"))
                        value = text(field(emit, "value")) or name
                        if value in bindings and (owner, "emit", name) in ports:
                            edge(parsed, emit, bindings[value], ports[(owner, "emit", name)], "exports_binding")
            if editor and declaration.type in {'workflow_definition', 'process_definition'}:
                for item in walk(declaration, callbacks):
                    if item.type in {'if_statement', 'if_expression', 'switch_statement', 'when_section'}:
                        title = 'Task condition' if item.type == 'when_section' else 'Workflow condition'
                        add_node(parsed, item, 'editor_condition', title, f'{owner}:{item.start_byte}', editor_owner=owner,
                                 editor_value=editor_span(field(item, 'condition')), summary=text(item)[:700])
                    if declaration.type == 'process_definition' and item.type in {'call_expression', 'command_expression'} and text(field(item, 'function')) == 'publishDir':
                        add_node(parsed, item, 'editor_delivery', 'Publish directory', f'{owner}:{item.start_byte}', editor_owner=owner,
                                 summary=text(item)[:700])
                    if declaration.type == 'workflow_definition' and item.type in {'assignment', 'variable_declaration'}:
                        lhs = field(item, 'left') if item.type == 'assignment' else field(item, 'name')
                        rhs = field(item, 'right') if item.type == 'assignment' else field(item, 'value')
                        if lhs is not None and lhs.type == 'identifier' and rhs is not None:
                            add_node(parsed, item, 'editor_binding', text(lhs), f'{owner}:{item.start_byte}', editor_owner=owner,
                                     editor_value=editor_span(rhs, opaque_callbacks=bool(callbacks)), editor_direct=editor_statement(item, declaration) == item,
                                     summary=text(rhs)[:700],
                                     **({'editor_chain': editor_local_chain(rhs)} if rhs.type == 'closure' else {}))
        if editor:
            for parsed in files.values():
                for declaration in parsed['tree'].root_node.named_children:
                    if declaration.type == 'param_assignment':
                        identifiers = [child for child in declaration.named_children if child.type == 'identifier']
                        if len(identifiers) == 1:
                            add_node(parsed, declaration, 'editor_setting', text(identifiers[0]), str(declaration.start_byte), editor_value=editor_span(field(declaration, 'value')))
                    elif declaration.type == 'output_definition':
                        for item in declaration.named_children:
                            if item.type != 'output_declaration':
                                continue
                            name = text(field(item, 'name'))
                            body = field(item, 'body')
                            location = None
                            for candidate in body.named_children if body is not None else []:
                                parts = candidate.named_children if candidate.type == 'expression_statement' else []
                                invocation = parts[0] if len(parts) == 1 else candidate
                                if text(field(invocation, 'function')) != 'path':
                                    continue
                                args = field(invocation, 'arguments')
                                if args is not None and len(args.named_children) == 1:
                                    location = editor_span(args.named_children[0])
                            add_node(parsed, item, 'editor_delivery', name, str(item.start_byte), editor_value=location, summary=text(item)[:1000])
        extraction = {"nodes": nodes, "edges": edges, "issues": issues, "protocol": PROTOCOL, "adapter_sha256": self.adapter_hash, "graphify_build_sha256": self.graphify_code_hash, "graphify_query_sha256": self.graphify_query_hash, "grammar": {"version": self.grammar_version, "binary_sha256": self.grammar_hash}, "files": [{"path": p["relative"], "sha256": p["sha256"]} for p in files.values()]}
        result = {"extraction": extraction}
        if not self.structure_only:
            from graphify.validate import assert_valid
            from graphify.build import build_from_json
            assert_valid(extraction)
            result['graph'] = build_from_json(extraction, directed=True, dedup=False, root=self.root)
        self.graph_cache = (fingerprint, result)
        return result, {"fingerprint": fingerprint, "parsedFiles": parsed_count, "reachableFiles": len(files), "cacheHit": False, "elapsedMs": round((time.perf_counter() - started) * 1000, 3)}

    def context(self, request):
        editor = self.structure_only and request.get("editor") is True
        result, stats = self.index(request.get("entry", "main.nf"), editor, editor and request.get("parser") == "v1")
        if self.structure_only:
            # Same CST extractor, without importing Graphify/NetworkX. This is
            # scoped source inspection, not a substitute graph-query algorithm.
            extraction = result['extraction']
            nodes = extraction['nodes']
            symbol, file = request.get('symbol'), request.get('file')
            candidates = [n for n in nodes if n['label'] == symbol and (not file or n['source_file'] == file)] if symbol else []
            declarations = [n for n in candidates if n['type'].endswith('_definition')]
            candidates = declarations or [n for n in candidates if n['type'] != 'call'] or candidates
            if symbol and len(candidates) != 1:
                return {'status': 'AMBIGUOUS' if candidates else 'NOT_FOUND', 'matches': [n['id'] for n in candidates], 'stats': stats, 'detail': 'Supply an exact symbol and file; no declaration guessed'}
            def scoped(node):
                if file and node['source_file'] != file:
                    return False
                if not symbol:
                    return True
                owner = candidates[0]
                return node['source_file'] == owner['source_file'] and owner['start_byte'] <= node['start_byte'] and node['end_byte'] <= owner['end_byte']
            facts = [dict(label=n['label'], kind=n['type'], confidence=n.get('confidence'), source_file=n['source_file'], source_location=n.get('source_location'), source=n.get('contract', n.get('summary', ''))[:700]) for n in nodes if scoped(n) and n['type'] in {'take', 'emit', 'returned_field'}]
            branches = [dict(source_file=n['source_file'], source_location=n['source_location'], source_sha256=n['source_sha256'], operator=n['label'], labels=n['branch_labels'], destructuredOutputs=n.get('destructured_outputs', [])) for n in nodes if scoped(n) and n.get('branch_labels')]
            response = {'status': 'PARTIAL' if extraction['issues'] else 'INDEXED', 'backend': 'tree-sitter', 'scope': 'Source facts only; Graphify traversal was not run', 'stats': stats, 'nodes': len(nodes), 'edges': len(extraction['edges']), 'contractFacts': facts[:20], 'contractFactsTruncated': len(facts) > 20, 'branchFacts': branches[:12], 'branchFactsTruncated': len(branches) > 12, 'issues': extraction['issues']}
            if request.get('export'):
                response['extraction'] = extraction
            return response
        overlay = request.get('overlay') or {}
        if overlay.get('nodes') or overlay.get('edges'):
            if len(overlay.get('nodes', [])) > 1000 or len(overlay.get('edges', [])) > 4000:
                raise ValueError('Knowledge overlay exceeds the bounded query size')
            overlay_hash = digest(json.dumps(overlay, sort_keys=True).encode())
            key = (stats['fingerprint'], overlay_hash)
            cached = self.overlay_cache is not None and self.overlay_cache[0] == key
            if cached:
                result = self.overlay_cache[1]
            else:
                from graphify.validate import assert_valid
                from graphify.build import build_from_json
                merged = {**result['extraction'], 'nodes': [dict(n) for n in result['extraction']['nodes']] + overlay.get('nodes', []), 'edges': [dict(e) for e in result['extraction']['edges']] + overlay.get('edges', [])}
                assert_valid(merged)
                result = {'extraction': merged, 'graph': build_from_json(merged, directed=True, dedup=False, root=self.root)}
                self.overlay_cache = (key, result)
            stats = {**stats, 'overlayFingerprint': overlay_hash, 'overlayCacheHit': cached}
        graph = result["graph"]
        symbol, file = request.get("symbol"), request.get("file")
        candidates = [n for n in result["extraction"]["nodes"] if n["label"] == symbol and (not file or n["source_file"] == file)] if symbol else []
        # Calls share the callee's display label; they are uses, not competing
        # declarations. Prefer actual declarations, then import/port bindings.
        declarations = [n for n in candidates if n["type"].endswith("_definition")]
        bindings = [n for n in candidates if n["type"] != "call"]
        seeds = [n["id"] for n in (declarations or bindings or candidates)] if symbol else None
        if symbol and len(seeds) != 1:
            return {"status": "AMBIGUOUS" if seeds else "NOT_FOUND", "matches": seeds, "detail": "Supply an exact symbol and root-relative file; no declaration guessed", "stats": stats}
        query_graph = graph
        if seeds:
            # File containment is useful in the export, but is an irrelevant hub
            # during a focused contract query. Keep resolvable calls and possible
            # dataflow methods; omit generic println/regex/logging call chatter.
            allowed = set()
            for nid, attrs in graph.nodes(data=True):
                kind = attrs.get("type")
                resolved = kind == "call" and any(d.get("relation") == "calls" for _, _, d in graph.out_edges(nid, data=True))
                if nid in seeds or kind != "file" and (kind != "call" or resolved or attrs.get("projection_syntax") or attrs.get('dataflow_candidate') or attrs.get('closure_labels') or attrs.get("label") in FLOW_METHODS):
                    allowed.add(nid)
            query_graph = graph.subgraph(allowed).copy()
        budget = min(6000, max(300, request.get("budget", 1800)))
        focused = request.get('retrievalGoal') in {'implementation', 'symbol', 'dataflow', 'repair', 'completion'}
        if focused:
            # Our extractor records relation, not Graphify's inferred context.
            # Traverse actual directed relationships; wording must not erase edges.
            if not seeds:
                exact_file = file or request.get('entry', 'main.nf')
                owners = [n for n in result['extraction']['nodes'] if n['source_file'] == exact_file and n['type'].endswith('_definition')]
                seeds = [n['id'] for n in owners if n.get('label') in {'<entry>', '<anonymous>', 'workflow'}] or [n['id'] for n in owners[:1]]
            query_graph = query_graph.subgraph([nid for nid, attrs in query_graph.nodes(data=True) if attrs.get('type') != 'file']).copy()
            depth = min(3, max(1, request.get('depth', 1)))
            reached, frontier = set(seeds or []), set(seeds or [])
            for _ in range(depth):
                adjacent = {v for n in frontier for v in (*query_graph.successors(n), *query_graph.predecessors(n))}
                frontier = adjacent - reached
                reached.update(frontier)
            relation_edges = [dict(source=u, target=v, relation=d.get('relation'), direction='source_to_target') for u, v, d in query_graph.edges(data=True) if u in reached and v in reached]
            rendered = json.dumps({'goal': request['retrievalGoal'], 'seeds': seeds, 'depth': depth, 'relationships': relation_edges}, ensure_ascii=False)
        else:
            from graphify.serve import _query_graph_text, _resolve_context_filters
            resolved_filters, filter_source = _resolve_context_filters(request.get('query') or symbol or request.get('entry', 'main.nf'))
            rendered = _query_graph_text(query_graph, request.get("query") or symbol or request.get("entry", "main.nf"), seeds=seeds, depth=min(3, max(1, request.get("depth", 2))), token_budget=budget, seed_root=self.root)
        # Graphify intentionally retains all edges once every node fits, which
        # can exceed --budget. Our agent view has an explicit, visible line cap.
        truncated = len(rendered) > budget * 3
        if truncated:
            rendered = rendered[:budget * 3].rsplit('\n', 1)[0] + '\n[Source context truncated; narrow the symbol/depth or increase budget.]'
        selected = [n for n in result["extraction"]["nodes"] if n["id"] in (seeds or [])]
        fact_nodes = sorted({v for seed in seeds or [] for _, v, _ in graph.out_edges(seed, data=True) if graph.nodes[v].get('type') in {'take', 'emit', 'returned_field'}}, key=lambda v: (graph.nodes[v].get('source_file', ''), graph.nodes[v].get('start_byte', 0)))
        facts = [dict(label=graph.nodes[v].get('label'), kind=graph.nodes[v].get('type'), confidence=graph.nodes[v].get('confidence'), source_file=graph.nodes[v].get('source_file'), source_location=graph.nodes[v].get('source_location'), source=graph.nodes[v].get('summary', '')[:500]) for v in fact_nodes[:16]]
        # Graphify's renderer omits our custom projection attribute. Return the
        # nearby literal syntax explicitly, including truncation and provenance.
        nearby = set(seeds or [])
        frontier = nearby.copy()
        for _ in range(min(3, max(1, request.get('depth', 1 if focused else 2)))):
            adjacent = {v for n in frontier for v in (*query_graph.successors(n), *query_graph.predecessors(n))}
            frontier = adjacent - nearby
            nearby.update(frontier)
        projections = [dict(source_file=n['source_file'], source_location=n['source_location'], source_sha256=n['source_sha256'], expression=n['expression'][:700], shape=n['projection_syntax']) for n in result['extraction']['nodes'] if n['id'] in nearby and n.get('projection_syntax')]
        branches = [dict(source_file=n['source_file'], source_location=n['source_location'], source_sha256=n['source_sha256'], operator=n['label'], labels=n['branch_labels'], destructuredOutputs=n.get('destructured_outputs', []), scope='Extracted labels and assignment positions; runtime routing still requires execution') for n in result['extraction']['nodes'] if n['id'] in nearby and n.get('branch_labels')]
        knowledge = [dict(id=n['id'], kind=n['type'], label=n['label'], confidence=n.get('confidence'), source_file=n['source_file'], source_location=n.get('source_location'), detail=n.get('summary', '')[:1200], provenance=n.get('provenance'), validity=n.get('validity')) for n in result['extraction']['nodes'] if n.get('knowledge') and (not seeds or n['id'] in nearby)]
        response = {"status": "PARTIAL" if result["extraction"]["issues"] else "INDEXED", "scope": "Source, documentation, requirements and observed runtime evidence; no scientific pass inferred", "stats": stats, "context": rendered, "contextTruncated": truncated, "declarations": selected, "contractFacts": facts, "contractFactsTruncated": len(fact_nodes) > 16, "projectionFacts": projections[:12], "projectionFactsTruncated": len(projections) > 12, "branchFacts": branches[:12], "branchFactsTruncated": len(branches) > 12, "knowledgeFacts": knowledge[:24], "knowledgeFactsTruncated": len(knowledge) > 24, "issues": result["extraction"]["issues"], "nodes": len(graph), "edges": graph.number_of_edges()}
        response['retrieval'] = {'mode': 'nextflow_relations' if focused else 'graphify_exploration', 'goal': request.get('retrievalGoal'), 'filters': [] if focused else resolved_filters, 'filterSource': 'nextflow_relations' if focused else filter_source, 'filterField': 'relation' if focused else 'context', 'depth': min(3, max(1, request.get('depth', 1 if focused else 2)))}
        if focused:
            response['relationships'] = relation_edges
        if request.get('export'):
            response['extraction'] = result['extraction']
            response['relatedNodeIds'] = [n['id'] for n in result['extraction']['nodes'] if n['id'] in nearby]
        return response


def main():
    engines = {}
    for line in sys.stdin:
        try:
            request = json.loads(line)
            root = str(Path(request["project"]).resolve())
            key = (root, request.get('structureOnly') is True)
            if key not in engines:
                engines[key] = NextflowGraph(root, structure_only=key[1])
            engine = engines[key]
            result = engine.context(request)
            print(json.dumps({"id": request.get("id"), "result": result}), flush=True)
        except Exception as exc:
            print(json.dumps({"id": locals().get("request", {}).get("id"), "error": str(exc)}), flush=True)


if __name__ == "__main__":
    main()
