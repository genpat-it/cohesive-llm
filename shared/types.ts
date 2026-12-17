export type Verdict = 'PASS' | 'FAIL' | 'BLOCKED' | 'NOT_RUN';
export type SyntaxParser = 'v1'|'v2';
export type ControllerMode = 'legacy'|'staged';
export interface ControllerProgress {mode:ControllerMode;stage:string;detail:string}
export interface WorkflowRequirements {version:1;id:string;requests:Array<{id:string;text:string;sha256:string}>;requirements:Array<{id:string;description:string;required:boolean;checkerIds:string[];scope:string}>;assumptions:string[];scope:string}
export interface OutputStructureView {status:'PASS'|'FAIL'|'BLOCKED'|'NOT_APPLICABLE';detail:string;scope:string;evidenceUse:'fresh'|'reused'|'last_observed';checks:Array<{output:string;workflow?:string;status:'PASS'|'FAIL'|'BLOCKED';rows:number;issues:Array<{row?:number;path:string;expected:string;observed:string;detail:string}>;unknownFields:string[]}>}
export interface WorkflowVerificationView {repairFindings?:Array<{code:string;status:'FAIL'|'INVESTIGATE';detail:string;nextAction:string;source?:{path:string;line:number};requirement?:{quote:string};observed?:unknown}>;outputStructure?:OutputStructureView;blockingIssue?:{category:'infrastructure'|'unsupported'|'cancelled';phase:string;code:string;owner:string;detail:string};status:'PASS'|'FAIL'|'BLOCKED';complete:boolean;scope:string;stale?:boolean;detail?:string;evidenceUse?:'fresh'|'reused'|'last_observed';executionStatus?:'PASS'|'FAIL'|'BLOCKED';coverageStatus?:'PASS'|'FAIL'|'BLOCKED'|'UNVERIFIED';checks:Array<{id:string;kind:string;path:string;status:'PASS'|'FAIL'|'BLOCKED';certified:boolean;detail:string;scope:string}>;coverage:{verified:string[];unverified:Array<{id:string;reason:string}>};execution:Validation;receiptIds:string[];reused:boolean;limitations:string[]}
export interface Finding { kind:string; status:Verdict; detail:string; path?:string; line?:number; expected?:unknown; observed?:unknown }
export interface PublicationAudit {status:'COLLISION'|'OBSERVED'|'UNVERIFIED';observedDestinations:number;collisionCount:number;collisions:Array<{destination:string;sourceCount:number;sources:string[]}>;detail:string;scope:string}
export interface Validation { id:string; sourceHash:string; entry?:string; entrySourceSha256?:string; version:string; parser?:SyntaxParser; mode:'lint'|'preview'|'stub'|'functional'; status:Verdict; findings:Finding[]; stdout:string; stderr:string; elapsedMs:number;publication?:PublicationAudit }
export interface DiagramDiagnostic {path:string;line?:number;column?:number;message:string}
export interface DiagramRun {id:string;entry:string;version:string;parser?:SyntaxParser;mode:'preview'|'stub'|'functional';projectHash:string;artifactSha256:string}
export interface DiagramInterface {name:string;inputs:string[];outputs:string[]}
export interface Diagram {sourceHash:string;revisionHash?:string;viewPath?:string;origin?:'language-server'|'nextflow-run'|'structural-draft';partial?:boolean;mermaid:string;stale:boolean;error?:string;links:Record<string,{path:string;line:number;label?:string}>;diagnostics?:DiagramDiagnostic[];run?:DiagramRun;interfaces?:DiagramInterface[]}
export interface StudioJob {id:string;kind:string;status:string;createdAt:string;startedAt?:string;controllerMode?:ControllerMode}
export interface Project { id:string; name:string; createdAt:string; updatedAt:string }
export interface Session { id:string; projectId:string; title:string; createdAt:string }
export interface StudioEvent { id:number; sessionId:string; kind:string; data:unknown; createdAt:string }
export interface KnowledgeCheck {status:'PASS'|'FAIL'|'BLOCKED';detail:string;scope:string;sourceHash:string;projectHash?:string;version?:string;parser?:string;mode?:string;stale?:boolean;counterexamples:Array<{kind:string;verdict:string;detail:string;file?:string;location?:string;selectedValue?:string;[key:string]:unknown}>}
export interface Message { role:'user'|'assistant'; text:string; createdAt:string }
export interface FileEntry { path:string; size:number }
export interface Sample { id:string; group?:string; reference?:string; [key:string]:unknown }
export type Relation = 'input_reordering'|'sample_addition'|'sample_removal'|'reference_broadcast'|'group_separation'|'required_outputs'|'preservation';
export interface Obligation { relation:Relation; independent?:boolean; outputs?:string[]; description:string }
export interface BehaviorSpec { version:1; samples:Sample[]; obligations:Obligation[]; observationFile:string; parameters?:Record<string,unknown>; execution:'stub'|'functional'; inputParameter:string }
export interface Observation { sample:string; group?:string; reference?:string; output:string; value?:unknown }
export interface Witness { status:Verdict; relation:Relation; detail:string; baseline:Observation[]; followup:Observation[]; samples:Sample[]; runs:number; evidenceScope:string }
