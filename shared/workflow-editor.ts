import type {SyntaxParser, Verdict} from './types.ts';

export type EditorScalar = string | number | boolean | null;
export interface EditorRuntime {version: string; parser: SyntaxParser}
export interface EditorSource {path: string; line: number; start: number; end: number; sha256: string}
export interface EditorPort {
  id: string;
  label: string;
  contract?: string;
  expression?: string;
  carrier?: 'queue' | 'value' | 'unknown';
  position?: number;
  diagnostic?: {message: string; definition: EditorSource};
}
export interface EditorNode {
  id: string;
  scope: string;
  label: string;
  symbol: string;
  kind: 'input' | 'component' | 'operator' | 'binding' | 'output' | 'condition' | 'code';
  source: EditorSource;
  /** Operator token for navigation. The expression span above is used for edits. */
  operatorSource?: EditorSource;
  definition?: EditorSource;
  declarationName?: string;
  logic?: Array<{symbol:string; source:EditorSource}>;
  detail?: string;
  sourceRule?: {arguments?: Array<{name: string; expression: string}>; body?: string};
  inputs: EditorPort[];
  outputs: EditorPort[];
  expand?: string;
  editable?: boolean;
  template?: boolean;
  options?: string[];
}
export interface EditorEdge {id: string; from: string; out: string; to: string; in: string; editable: boolean}
export interface EditorSetting {
  key: string;
  previewIds?: string[];
  value?: EditorScalar;
  source?: EditorSource;
  origin: string;
  editable: boolean;
  scope?: string;
  description?: string;
  choices?: EditorScalar[];
}
export interface EditorEvidence {
  imported?: boolean;
  freshness: 'current' | 'earlier';
  scope: string;
  native: Verdict;
  mode?: 'lint' | 'preview' | 'stub' | 'functional';
  verdict?: Verdict;
  finding?: string;
  observation: string;
  observationDetail?: string;
  behavior: string;
  receipts: string[];
  outputs: Array<{node?: string; workflow: string; port: string; count: number; complete: boolean; rows: unknown[]}>;
}
export interface OperatorField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'boolean' | 'choice';
  initial: string | number | boolean;
  choices?: string[];
}
export interface OperatorCard {
  name: string;
  family: string;
  label: string;
  description: string;
  input: string;
  output: string;
  fields: OperatorField[];
  options: OperatorField[];
  documentation: string;
  guided: boolean;
}
export interface EditorComponent {
  id: string;
  label: string;
  symbol: string;
  family: 'Local' | 'IZS' | 'nf-core';
  source: EditorSource;
  input?: string;
  output?: string;
}
export interface WorkflowEditorModel {
  entry: string;
  revision: string;
  runtime: EditorRuntime;
  typing: 'typed' | 'legacy' | 'unresolved';
  root?: string;
  scopes: Array<{id: string; label: string; source: EditorSource; components: EditorComponent[]; readOnlyReason?: string}>;
  nodes: EditorNode[];
  edges: EditorEdge[];
  settings: EditorSetting[];
  tables: Array<{node:string;path:string;columns:string[];key?:string;count:number;rows:Record<string,string>[]}>;
  operators: OperatorCard[];
  issues: string[];
  sourceNotes?: string[];
  evidence?: EditorEvidence;
  undo?: string;
}
export type EditorOperation =
  | {kind: 'setting'; key: string; value: EditorScalar}
  | {kind: 'connect'; node: string; input: string; from: string; port: string}
  | {kind: 'literal'; node: string; input: string; value: EditorScalar}
  | {kind: 'option'; node: string; key: string; value: EditorScalar}
  | {kind: 'operator'; node: string; operator: string; fields: Record<string, EditorScalar>; other?: {node: string; port: string}}
  | {kind: 'insertOperator'; edge: string; operator: string; fields: Record<string, EditorScalar>; other?: {node: string; port: string}}
  | {kind: 'component'; node: string; component?: string}
  | {kind: 'importComponent'; scope: string; path: string; symbol: string; alias?: string}
  | {kind: 'insertComponent'; edge: string; component: string}
  | {kind: 'addComponent'; scope: string; from: string; port: string; component: string};

export interface EditorDraft {
  id: string;
  revision: string;
  entry: string;
  runtime: EditorRuntime;
  source: EditorSource;
  before: string;
  after: string;
  affected: Array<{id: string; label: string}>;
  summary: string;
  check?: EditorEvidence;
}
