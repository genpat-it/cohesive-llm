#!/usr/bin/env python3
"""JSON stdin {source: str} -> CST locations/interfaces. Not a native validator."""
import hashlib, importlib.metadata, json, pathlib, re, sys
from tree_sitter import Language, Parser
import tree_sitter_nextflow

packet=json.load(sys.stdin)
source=packet['source'].encode('utf-8')
if len(source)>2_000_000:raise ValueError('Source exceeds parser limit')
root=Parser(Language(tree_sitter_nextflow.language())).parse(source).root_node
def span(node):
    return dict(startByte=node.start_byte,endByte=node.end_byte,startLine=node.start_point.row+1,endLine=node.end_point.row+1)
def field(node,name):
    child=node.child_by_field_name(name)
    return child.text.decode('utf-8') if child else None
def process_port(entry):
    if entry.has_error or entry.type!='expression_statement' or len(entry.named_children)!=1:return None
    call=entry.named_children[0]
    if call.type not in ('command_expression','call_expression'):return None
    args=call.child_by_field_name('arguments')
    if args is None:return None
    emits=[item.child_by_field_name('value') for item in args.named_children
           if item.type=='named_argument' and field(item,'name')=='emit']
    if len(emits)==1 and emits[0] is not None and emits[0].type=='identifier':
        return emits[0].text.decode('utf-8')
definitions=[];includes=[]
def missing_guard_operands(condition):
    if condition is None:return []
    if condition.type=='parenthesized_expression' and len(condition.named_children)==1:
        return missing_guard_operands(condition.named_children[0])
    if condition.type!='binary_expression':return []
    left=condition.child_by_field_name('left')
    right=condition.child_by_field_name('right')
    operator=field(condition,'operator')
    if operator in ('||','&&'):
        a,b=missing_guard_operands(left),missing_guard_operands(right)
        return a+b if a and b else []
    if operator!='==' or left is None or right is None:return []
    operand=right if left.type=='null_literal' else left if right.type=='null_literal' else None
    if operand is None:return []
    text=operand.text.decode('utf-8')
    return [text] if re.fullmatch(r'(?:params\.)?[A-Za-z_]\w*',text) else []

def guarded_input_return(statement):
    if statement.type!='if_statement' or statement.has_error or statement.child_by_field_name('alternative') is not None:return None
    consequence=statement.child_by_field_name('consequence')
    if consequence is None or consequence.type!='block':return None
    body=[child for child in consequence.named_children if child.type not in ('comment','line_comment','block_comment')]
    if len(body)!=2 or body[0].type!='expression_statement' or body[1].type!='return_statement' or body[1].named_children:return None
    warning=body[0].named_children[0] if len(body[0].named_children)==1 else None
    if warning is None or warning.type not in ('call_expression','command_expression') or field(warning,'function')!='log.warn':return None
    args=warning.child_by_field_name('arguments')
    if args is None or len(args.named_children)!=1:return None
    literal=args.named_children[0]
    if literal.type!='string' or len(literal.named_children)!=1 or literal.named_children[0].type!='string_content':return None
    message=literal.named_children[0].text.decode('utf-8')
    if not message or len(message)>300 or re.search(r'[\r\n\\$]',message):return None
    operands=missing_guard_operands(statement.child_by_field_name('condition'))
    if operands and len(operands)<=6:return dict(operands=operands,message=message,**span(statement))

def workflow_control_flow(node):
    """Locations, not execution claims. Closures/functions have their own return scope."""
    main=next((c for c in node.named_children if c.type=='main_section'),None)
    body=main.named_children if main else [c for c in node.named_children if c.type not in ('identifier','take_section','emit_section','publish_section','on_complete_section','on_error_section')]
    statements=[c for c in body if c.type not in ('comment','line_comment','block_comment')]
    returns=[];calls=[];unknown=[]
    allowed={'expression_statement','assignment','variable_declaration','return_statement','parenthesized_expression','argument_list','call_expression','member_expression'}
    for statement in statements:
        if statement.type=='expression_statement' and not statement.has_error and len(statement.named_children)==1:
            expression=statement.named_children[0]
            if expression.type=='binary_expression' and field(expression,'operator')=='|':
                left,right=(expression.child_by_field_name(part) for part in ('left','right'))
                if left is not None and right is not None and right.type=='identifier' and (left.type=='identifier' or simple_callee(left)):
                    calls.append(dict(function=right.text.decode('utf-8'),unconditional=True,entryPipe=True,statementStartByte=statement.start_byte,**span(expression)))
        stack=[(statement,[])];seen=0
        while stack:
            item,parents=stack.pop();seen+=1
            if seen>20000:raise ValueError('Workflow statement exceeds control-flow node limit')
            if item.type in ('closure','function_definition','workflow_definition','process_definition'):continue
            if item.type=='ERROR' and any(word in item.text.decode('utf-8') for word in ('return','break','continue')):
                unknown.append(dict(type=item.type,**span(item)))
            if item.type=='return_statement':
                expression=next(iter(item.named_children),None)
                returns.append(dict(direct=item==statement,statementStartByte=statement.start_byte,expression=dict(text=expression.text.decode('utf-8'),**span(expression)) if expression else None,**span(item)))
            if item.type=='call_expression':
                function=item.child_by_field_name('function')
                calls.append(dict(function=function.text.decode('utf-8') if function else None,unconditional=all(parent.type in allowed for parent in parents),statementStartByte=statement.start_byte,**span(item)))
            stack.extend((child,parents+[item]) for child in reversed(item.named_children))
    if packet.get('deliveryFlow') is True and field(node,'name') is None:
        guards=[guard for statement in statements[:50] if (guard:=guarded_input_return(statement)) is not None]
    else:
        guards=[]
    return dict(statements=[dict(type=s.type,**span(s)) for s in statements],returns=returns,calls=calls,unknown=unknown,
                **({'inputGuards':guards} if guards else {}))

# These transformations retain a single channel receiver. Multi-input and
# dynamic calls cannot establish which producer feeds an emitted channel.
single_receiver={'map','flatMap','flatten','filter','groupTuple','collect','toList','toSortedList',
                 'distinct','unique','take','first','last','until','view','dump','buffer','collate','transpose','count','reduce'}
def simple_callee(call):
    function=call.child_by_field_name('function') if call is not None and call.type=='call_expression' else None
    return function.text.decode('utf-8') if function is not None and function.type=='identifier' else None

def predicate_site(call,operator,port=None):
    closure=call.child_by_field_name('closure')
    if closure is None or call.has_error:return None
    params=closure.child_by_field_name('parameters')
    names=[field(item,'name') for item in params.named_children] if params else ['it']
    if not names or None in names or len(set(names))!=len(names):return None
    statements=[item for item in closure.named_children if item!=params and item.type!='comment']
    if port is not None:
        # A later branch can lose a record to an earlier one. Diagnose only
        # the first branch's own predicate here.
        if not statements or statements[0].type!='labeled_statement' or field(statements[0],'label')!=port:return None
        statements=[item for item in statements[0].named_children if item.type!='identifier']
    if len(statements)!=1 or statements[0].type not in ('expression_statement','return_statement'):return None
    nodes=statements[0].named_children
    if len(nodes)!=1:return None
    expr=nodes[0]
    operation=next((child.type for child in expr.children if child.type in ('==','!=')),None) if expr.type=='binary_expression' else None
    if operation:
        operands=[expr.child_by_field_name(name) for name in ('left','right')]
    elif expr.type=='call_expression' and expr.child_by_field_name('closure') is None:
        method=expr.child_by_field_name('function')
        arguments=expr.child_by_field_name('arguments')
        if method is None or method.type!='member_expression' or field(method,'property')!='contains' or arguments is None or len(arguments.named_children)!=1:return None
        if not any(child.type=='.' for child in method.children):return None
        operation='contains'
        operands=[arguments.named_children[0],method.child_by_field_name('object')]
    else:return None
    for i,operand in enumerate(operands if operation!='contains' else operands[:1]):
        if operand is None:continue
        obj=operand.child_by_field_name('object')
        base=operand if operand.type=='identifier' else obj
        if base is None or base.type!='identifier' or base.text.decode('utf-8') not in names:continue
        field_path=[names.index(base.text.decode('utf-8'))] if len(names)>1 else []
        if operand.type=='index_expression':
            index=field(operand,'index')
            if not index or not re.fullmatch(r'\d{1,2}',index):return None
            field_path.append(int(index))
        elif operand.type=='member_expression' and any(child.type=='.' for child in operand.children):
            prop=field(operand,'property')
            if not prop or not re.fullmatch(r'[A-Za-z_]\w*',prop):return None
            field_path.append(prop)
        elif operand.type!='identifier':return None
        selector=operands[1-i]
        if selector is None or not re.fullmatch(rb'(?:params\.)?[A-Za-z_]\w*',selector.text) or selector.text.decode('utf-8') in names:return None
        return dict(operator=operator,operation=operation,key=operand.text.decode('utf-8'),field=field_path,
                    selector=selector.text.decode('utf-8'),expression=expr.text.decode('utf-8')[:300],**span(expr))

def same_handle_mix(expression):
    terms=[]
    while expression is not None and expression.type=='call_expression' and len(terms)<8:
        callee=expression.child_by_field_name('function')
        args=expression.child_by_field_name('arguments')
        if (callee is None or callee.type!='member_expression' or field(callee,'property')!='mix'
            or not any(child.type=='.' for child in callee.children) or args is None
            or expression.child_by_field_name('closure') is not None):return None
        terms.extend(item for item in args.named_children if item.type not in ('comment','line_comment','block_comment'))
        expression=callee.child_by_field_name('object')
    if expression is None:return None
    terms.append(expression)
    if not 2<=len(terms)<=8:return None
    ports=[];binding=None
    for term in terms:
        if term.type!='member_expression' or term.has_error or not any(child.type=='.' for child in term.children):return None
        receiver=term.child_by_field_name('object');port=term.child_by_field_name('property')
        if receiver is None or receiver.type!='identifier' or port is None or port.type!='identifier':return None
        name=receiver.text.decode('utf-8')
        if binding is not None and binding!=name:return None
        binding=name;ports.append(port.text.decode('utf-8'))
    if len(set(ports))==len(ports):return dict(binding=binding,ports=ports)

def delivery_head(expression,allow_pair=True):
    transforms=0;selector=None;branch=None;multi_map=None;transparent=True
    while expression is not None and expression.type=='call_expression':
        function=expression.child_by_field_name('function')
        if function is None or function.type!='member_expression':break
        operator=field(function,'property')
        if transparent and operator in ('filter','until') and selector is None:
            selector=predicate_site(expression,operator)
        if transparent and operator=='branch':
            closure=expression.child_by_field_name('closure')
            port=next((field(item,'label') for item in closure.named_children if item.type=='labeled_statement'),None) if closure else None
            site=port and predicate_site(expression,'branch',port)
            if site:branch=dict(port=port,site=site)
        if operator=='mix':
            mix=same_handle_mix(expression)
            if mix:return dict(text='',transforms=transforms+1,mixedPorts=mix,**span(expression))
        if allow_pair and operator=='cross' and not expression.has_error and any(child.type=='.' for child in function.children):
            args=expression.child_by_field_name('arguments')
            inputs=[node for node in args.named_children if node.type not in ('comment','line_comment','block_comment')] if args else []
            if len(inputs)==1:
                left=delivery_head(function.child_by_field_name('object'),False)
                right=delivery_head(inputs[0],False)
                if left and right:
                    return dict(text='',transforms=transforms+1,pairedInputs=[left,right],**span(expression))
        if operator=='multiMap' and transforms==0:
            closure=expression.child_by_field_name('closure')
            if closure and not closure.has_error and any(child.type=='.' for child in function.children):
                labels=[field(item,'label') for item in closure.named_children if item.type=='labeled_statement']
                if 2<=len(labels)<=8 and all(label and re.fullmatch(r'[A-Za-z_]\w*',label) for label in labels) and len(set(labels))==len(labels):
                    multi_map=labels
        if operator not in single_receiver and not (operator=='branch' and branch) and not (operator=='multiMap' and multi_map):
            if selector:return dict(text='',transforms=transforms,selector=selector,**span(expression))
            return None
        arguments=expression.child_by_field_name('arguments')
        transparent=transparent and operator in ('view','dump') and expression.child_by_field_name('closure') is None and not (
            arguments is not None and arguments.named_children)
        expression=function.child_by_field_name('object')
        transforms+=1
    if expression is not None and not expression.has_error and expression.end_byte-expression.start_byte<=600:
        head=dict(text='' if branch else expression.text.decode('utf-8'),transforms=transforms,**span(expression))
        if selector:head['selector']=selector
        if branch:head['branch']=branch
        if multi_map:head['multiMapPorts']=multi_map
        if component:=simple_callee(expression):head['component']=component
        if expression.type=='member_expression':
            component=simple_callee(expression.child_by_field_name('object'))
            port=expression.child_by_field_name('property')
            # A normal property on a direct call, with the arguments kept as
            # source. A safe/spread receiver can have different semantics.
            if component and port is not None and port.type=='identifier' and any(c.type=='.' for c in expression.children):
                head.update(component=component,port=port.text.decode('utf-8'))
        return head

def delivery_assignment(node):
    if node.type in ('assignment','variable_declaration'):
        lhs=node.child_by_field_name('left' if node.type=='assignment' else 'name')
        if lhs and lhs.type=='identifier':
            return lhs.text.decode('utf-8'),node.child_by_field_name('right' if node.type=='assignment' else 'value')
    if node.type=='call_expression':
        function=node.child_by_field_name('function')
        if function is not None and function.type=='member_expression' and field(function,'property')=='set':
            closure=node.child_by_field_name('closure')
            if closure is None:return None
            names=closure.named_children
            # A literal single target is the only supported set binding. A
            # compound closure can still shadow a name and prevents proof.
            target=re.fullmatch(rb'\{\s*([A-Za-z_]\w*)\s*\}',closure.text)
            if target and node.child_by_field_name('arguments') is None:
                return target[1].decode('utf-8'),function.child_by_field_name('object')
            if len(names)==1 and names[0].type=='identifier':
                return names[0].text.decode('utf-8'),None

def workflow_delivery_bindings(node):
    statements=[item for child in node.named_children
                for item in (child.named_children if child.type in ('main_section','emit_section') else [child])]
    bindings=[]; emissions=[]; unconditional=set()
    for statement in statements:
        item=statement.named_children[0] if statement.type=='expression_statement' and len(statement.named_children)==1 else statement
        if item.has_error:continue
        assignment=delivery_assignment(item)
        if assignment:
            name,expression=assignment
            unconditional.add(item.id)
            bindings.append(dict(name=name,head=delivery_head(expression),**span(statement)))
        if item.type=='workflow_emit':
            emissions.append(dict(name=field(item,'name'),head=delivery_head(item.child_by_field_name('value')),**span(item)))
    conditional=set(); stack=list(node.named_children);seen=0
    while stack:
        item=stack.pop();seen+=1
        if seen>20000:return None
        if item.id not in unconditional:
            assignment=delivery_assignment(item)
            if assignment:conditional.add(assignment[0])
        stack.extend(item.named_children)
    return dict(bindings=bindings,emissions=emissions,conditional=sorted(conditional))
for node in root.named_children:
    if node.type=='include_declaration':
        module=node.child_by_field_name('source')
        literal=module is not None and module.type=='string' and all(c.type=='string_content' for c in module.named_children)
        includes.append(dict(module=''.join(c.text.decode('utf-8') for c in module.named_children) if literal else None,hasError=node.has_error,items=[dict(name=field(c,'name'),alias=field(c,'alias')) for c in node.named_children if c.type=='include_item'],**span(node)))
    if node.type not in ('workflow_definition','process_definition','function_definition'):continue
    sections=[]
    for section in node.named_children:
        if not section.type.endswith('_section'):continue
        item=dict(type=section.type,hasError=section.has_error,**span(section))
        if section.type in ('take_section','emit_section','input_section','output_section'):
            item['text']=section.text.decode('utf-8')[:4000]
            item['entries']=[]
            for child in section.named_children:
                if child.type in ('comment','line_comment','block_comment'):continue
                entry=dict(type=child.type,name=field(child,'name'),value=field(child,'value'),**span(child))
                if section.type=='output_section' and node.type=='process_definition':
                    port=process_port(child)
                    if port:entry['port']=port
                item['entries'].append(entry)
        sections.append(item)
    bindings=[]
    for section in node.named_children:
        if section.type not in ('main_section','take_section'):continue
        for item in section.named_children:
            if section.type=='take_section' and item.type=='workflow_take':
                name=field(item,'name')
                if name:bindings.append(dict(name=name,kind='take',**span(item)))
            elif item.type in ('assignment','variable_declaration') and not item.has_error:
                lhs=item.child_by_field_name('left' if item.type=='assignment' else 'name')
                if lhs and lhs.type=='identifier':
                    bindings.append(dict(name=lhs.text.decode('utf-8'),kind='binding',local=item.type=='variable_declaration' and item.text.lstrip().startswith(b'def '),value=field(item,'right' if item.type=='assignment' else 'value'),**span(item)))
    workflow={}
    if node.type=='workflow_definition':
        workflow['controlFlow']=workflow_control_flow(node)
        if packet.get('deliveryFlow') is True:workflow['deliveryFlow']=workflow_delivery_bindings(node)
        if packet.get('entryFlow') is True:
            opening=next((child for child in node.children if child.type=='{' and not child.is_missing),None)
            closing=node.children[-1] if node.children else None
            if opening is not None and closing is not None and closing.type=='}' and not closing.is_missing:
                workflow['entryBoundary']=dict(headerEndByte=opening.end_byte,bodyEndByte=closing.start_byte)
    definitions.append(dict(type=node.type,name=field(node,'name'),parameters=field(node,'parameters'),hasError=node.has_error,sections=sections,bindings=bindings,**workflow,**span(node)))
def parameter_setting(node,name):
    """Direct assignment or declaration of a requested parameter."""
    target=None;value=None;top_level=False
    if node.type=='param_assignment':
        target=next((child for child in node.named_children if child.type=='identifier'),None)
        value=node.child_by_field_name('value')
        top_level=node.parent==root
    elif node.type=='param_declaration':
        target=node.child_by_field_name('name')
        value=node.child_by_field_name('default')
        top_level=node.parent.type=='params_definition' and node.parent.parent==root
    elif node.type=='assignment':
        left=node.child_by_field_name('left')
        if left is None or left.type not in ('member_expression','index_expression') or field(left,'object')!='params':return
        target=left.child_by_field_name('property' if left.type=='member_expression' else 'index')
        value=node.child_by_field_name('right')
        top_level=(left.type=='member_expression' and node.parent==root and value is not None
                   and source[left.end_byte:value.start_byte].strip()==b'=')
    if target is None:return
    key=target.text.decode('utf-8')
    if target.type=='string':key=key[1:-1]
    if key!=name:return
    value_text=value.text.decode('utf-8') if value is not None else ''
    decimal=value is not None and value.type in ('integer_literal','unary_expression') and re.fullmatch(r'-?(?:0|[1-9][0-9]{0,15})',value_text)
    return dict(topLevel=top_level,type=value.type if value is not None else None,
                integer=value_text if decimal else None,value=value_text[:120],**span(node))

errors=[];error_count=0;calls=[];stack=[(root,None)];visited=0;parameterWrites=False;parameterReads=[]
parameter_name=packet.get('parameterSetting');parameter_settings=[]
guard_defaults_requested=any(d.get('controlFlow',{}).get('inputGuards') for d in definitions)
guard_defaults=[];guard_defaults_known=True
possible_bindings={};call_scopes=[]
while stack:
    node,scope=stack.pop();visited+=1
    if isinstance(parameter_name,str) and len(parameter_settings)<10:
        setting=parameter_setting(node,parameter_name)
        if setting is not None:parameter_settings.append(setting)
    if node.type in ('function_definition','workflow_definition','process_definition'):scope=node.start_byte
    if packet.get('deliveryFlow') is True and (node.type=='param_assignment' or
            node.type=='param_declaration' and node.child_by_field_name('default') is not None):
        parameterWrites=True
        if guard_defaults_requested:
            target=next((child for child in node.named_children if child.type=='identifier'),None) if node.type=='param_assignment' else node.child_by_field_name('name')
            value=node.child_by_field_name('value' if node.type=='param_assignment' else 'default')
            default=parameter_setting(node,target.text.decode('utf-8')) if target is not None else None
            literal=value is not None and (value.type in ('null_literal','boolean_literal','integer_literal','float_literal','decimal_literal') or
                value.type=='string' and all(child.type=='string_content' for child in value.named_children))
            if default and default['topLevel'] and literal and len(guard_defaults)<50:
                guard_defaults.append(dict(name=target.text.decode('utf-8'),type=value.type))
            else:
                guard_defaults_known=False
    if node.type in ('parameter','workflow_take','variable_declaration','assignment'):
        name=node.child_by_field_name('left' if node.type=='assignment' else 'name')
        if name is not None and name.type=='identifier':
            possible_bindings.setdefault(scope,set()).add(name.text.decode('utf-8'))
        if packet.get('deliveryFlow') is True:
            target=node.child_by_field_name('left')
            if target is not None and re.match(rb'params\b',target.text):
                parameterWrites=True
                guard_defaults_known=False
    if packet.get('deliveryFlow') is True and node.type=='identifier' and node.text==b'params':
        owner=node.parent
        if not (owner is not None and owner.type in ('member_expression','index_expression') and owner.child_by_field_name('object')==node):
            parameterWrites=True
            guard_defaults_known=False
        if not parameterWrites and owner.type=='member_expression' and len(parameterReads)<100:
            name=owner.child_by_field_name('property')
            if name is not None and name.type=='identifier':parameterReads.append(dict(name=name.text.decode('utf-8'),**span(owner)))
    if visited>200000:raise ValueError('Source exceeds parser node limit')
    if node.type=='ERROR' or node.is_missing:
        error_count+=1
        if len(errors)<30:
            parent=node.parent
            while parent and parent.type not in ('closure','call_expression','command_expression','function_definition','workflow_definition','process_definition'):parent=parent.parent
            container=node.parent
            bounded=None
            postfix_closure=None
            missing_postfix=node.is_missing and node.type=='identifier' and source[node.start_byte-2:node.start_byte] in (b'++',b'--')
            control_flow=False
            while container and container.type not in ('workflow_definition','process_definition','function_definition','main_section','emit_section','take_section'):
                delimiters={'closure':('{','}'),'parenthesized_expression':('(',')'),'argument_list':('(',')'),'list_literal':('[',']'),'map_literal':('[',']')}.get(container.type)
                if container.type in ('if_statement','switch_statement','while_statement','for_statement','try_statement','return_statement','throw_statement'):
                    control_flow=True
                if bounded is None and delimiters and len(container.children)>=2:
                    first,last=container.children[0],container.children[-1]
                    if (first.type,last.type)==delimiters and not first.is_missing and not last.is_missing and first.end_byte<=node.start_byte<node.end_byte<=last.start_byte:
                        bounded=dict(type=container.type,**span(container))
                if missing_postfix and postfix_closure is None and container.type=='closure' and len(container.children)>=2:
                    first,last=container.children[0],container.children[-1]
                    if first.type=='{' and last.type=='}' and not first.is_missing and not last.is_missing and first.end_byte<=node.start_byte<last.start_byte:
                        postfix_closure=dict(type=container.type,**span(container))
                container=container.parent
            errors.append(dict(type=node.type,missing=node.is_missing,text=node.text.decode('utf-8')[:180],context=dict(type=parent.type,text=parent.text.decode('utf-8')[:650],**span(parent)) if parent else None,boundedExpression=None if control_flow else bounded,boundedPostfixClosure=postfix_closure,**span(node)))
    if node.type=='call_expression' and len(calls)<1000:
        function=node.child_by_field_name('function')
        parent=node.parent
        while parent and parent.type!='workflow_definition':parent=parent.parent
        receiver=function.child_by_field_name('object') if function and function.type=='member_expression' else None
        callee=function.child_by_field_name('property') if receiver else function
        call=dict(function=function.text.decode('utf-8')[:250] if function else None,hasError=node.has_error,workflow=field(parent,'name') if parent else None,inWorkflow=parent is not None,**span(node))
        source_factory=(receiver is not None and receiver.type=='identifier' and receiver.text in (b'Channel',b'channel')
            and callee is not None and callee.text in (b'from',b'fromList',b'fromPath',b'fromFilePairs'))
        if packet.get('deliveryFlow') is True and (simple_callee(node) or source_factory) and not node.has_error:
            arguments=node.child_by_field_name('arguments')
            if arguments is not None:
                args=[item for item in arguments.named_children if item.type!='comment']
                option=next((i for i,item in enumerate(args) if item.type=='named_argument'),len(args))
                file_factory=source_factory and callee.text in (b'fromPath',b'fromFilePairs')
                if len(args)<=16 and (option==len(args) or file_factory and option and all(item.type=='named_argument' for item in args[option:])):
                    call['positionalArguments']=[item.text.decode('utf-8') if re.fullmatch(rb'(?:params\.)?[A-Za-z_]\w*',item.text) else None for item in args[:option]]
                    call['positionalArgumentSpans']=[span(item) for item in args[:option]]
        statement=node.parent
        if (packet.get('entryFlow') is True and not node.has_error and simple_callee(node) and
            statement is not None and statement.type=='expression_statement' and statement.parent==root and
            node.child_by_field_name('closure') is None):
            arguments=node.child_by_field_name('arguments')
            args=arguments.named_children if arguments is not None else []
            if arguments is not None and not args:call['standaloneZeroArgCall']=True
            if len(args)==1 and args[0].type=='identifier':call['topLevelArgument']=args[0].text.decode('utf-8')
        if callee and callee.type=='identifier':
            call['callee']=dict(name=callee.text.decode('utf-8'),**span(callee))
            if receiver:call['receiver']=dict(text=receiver.text.decode('utf-8')[:600],**span(receiver))
            if parent and receiver is None and callee.text in (b'collect',b'sort') and node.parent.type=='binary_expression':
                pipe=node.parent
                if pipe.child_by_field_name('right')==node and field(pipe,'operator')=='|':
                    left=pipe.child_by_field_name('left')
                    if left is not None and not left.has_error:
                        call['pipeReceiver']=span(left)
            if parent and receiver and callee.text==b'set' and statement is not None and not statement.has_error:
                target=statement.child_by_field_name('left') if statement.type=='assignment' else None
                if target is not None and target.type=='identifier' and statement.child_by_field_name('right')==node:
                    ancestor=statement.parent
                    while ancestor!=parent and ancestor.type in ('block','if_statement','main_section','expression_statement'):
                        ancestor=ancestor.parent
                    if ancestor==parent:call['channelAssignment']=dict(name=target.text.decode('utf-8'),**span(statement))
            if packet.get('deliveryFlow') is True and receiver is not None and callee.text==b'splitFastq' and not node.has_error:
                call['deliveryReceiver']=delivery_head(receiver)
            if receiver is not None and call['callee']['name'] in ('filter','branch','join','cross','combine','groupTuple','multiMap'):
                arguments=node.child_by_field_name('arguments')
                if arguments is not None:
                    call['arguments']=[dict(text=c.text.decode('utf-8')[:240],type=c.type,**span(c)) for c in arguments.named_children[:8]]
                closure=node.child_by_field_name('closure')
                if call['callee']['name'] in ('join','cross') and closure is None and arguments is not None and len(arguments.named_children)==1:
                    right=arguments.named_children[0]
                    if right.type in ('identifier','member_expression'):call['defaultMatchKey']=True
                if closure is not None and call['callee']['name'] in ('branch','multiMap'):
                    call['ports']=[field(c,'label') for c in closure.named_children if c.type=='labeled_statement'][:8]
        calls.append(call)
        call_scopes.append(scope)
    stack.extend((child,scope) for child in reversed(node.named_children))
# A binder anywhere in the enclosing declaration can make a same-named call
# ambiguous. This intentionally discounts some calls in disjoint nested scopes.
for call,scope in zip(calls,call_scopes):
    names={call['function']}
    if call.get('callee',{}).get('name') in ('from','fromList','fromPath','fromFilePairs'):
        receiver=call.get('receiver',{}).get('text')
        if receiver in ('Channel','channel'):names.add(receiver)
    if names.intersection(possible_bindings.get(scope,())) or names.intersection(possible_bindings.get(None,())):
        call['possibleLocalBinding']=True
binary=next(pathlib.Path(tree_sitter_nextflow.__file__).parent.glob('_binding*.so'))
print(json.dumps(dict(status='PARTIAL' if root.has_error else 'ANALYSED',scope='CST observations only; native Nextflow determines validity and execution',grammarVersion=importlib.metadata.version('tree-sitter-nextflow'),runtimeVersion=importlib.metadata.version('tree-sitter'),grammarBinarySha256=hashlib.sha256(binary.read_bytes()).hexdigest(),sourceSha256=hashlib.sha256(source).hexdigest(),hasErrors=root.has_error,errorCount=error_count,definitions=definitions,includes=includes,errors=errors,calls=calls,**({'parameterWrites':parameterWrites,'parameterReads':parameterReads if len(parameterReads)<100 else []} if packet.get('deliveryFlow') is True else {}),**({'parameterSettings':parameter_settings} if isinstance(parameter_name,str) else {}),**({'guardParameterDefaults':guard_defaults} if guard_defaults_requested and guard_defaults_known else {}))))
