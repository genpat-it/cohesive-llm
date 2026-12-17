import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validate} from '../src/nextflow.ts';
import {forcedStubRunLine,withoutGroovyComments,groovyLexicalProjection,withoutPureGroovyTypeReferences,groovyFileIO} from '../src/execution-analysis.ts';
import {evidenceRevision,evidenceMatches} from '../src/tool-evidence.ts';

test('Groovy comments cannot become file inputs while strings, slashy patterns and line offsets remain intact',()=>{
 const source=`// file(non-executable words)\n/* channel.fromPath(hidden expression)\n   import unsupported.Reader */\ndef url = 'https://example.invalid/a'\ndef regex = /https?:\\/\\/.*/\ndef block = """\n// shell text is still a string\n"""\nworkflow { channel.fromPath('inputs/*.fa') }\n`;
 const stripped=withoutGroovyComments(source);assert.equal(stripped.length,source.length);assert.equal(stripped.split('\n').length,source.split('\n').length);assert.ok(!stripped.includes('hidden expression'));assert.ok(!stripped.includes('non-executable words'));assert.ok(stripped.includes("'https://example.invalid/a'"));assert.ok(stripped.includes('/https?:\\/\\/.*/'));assert.ok(stripped.includes('// shell text is still a string'));
 assert.deepEqual(groovyFileIO('// file(not an input)\n/* new File(compute()) */',{}),{reads:[],writes:[],unknowns:[]});
});

test('type tests are separate from Java filesystem calls and unanalysed imports',()=>{
 const typeOnly='import java.nio.file.Path\nworkflow { def value = input instanceof Path; def y = input instanceof java.nio.file.Path }';
 const stripped=withoutPureGroovyTypeReferences(typeOnly);assert.ok(!stripped.includes('java.nio.'));assert.ok(!stripped.includes('import '));
 for(const source of ["import java.nio.file.Files\nworkflow { Files.readAllBytes(path) }", "workflow { java.nio.file.Files.readAllBytes(path) }", "import custom.Reader\nworkflow { Reader.read() }", "import java.nio.file.Path\nworkflow { Path.of(compute()) }"]){assert.equal(withoutPureGroovyTypeReferences(source),source);}
});

test('slashy return, escaped quotes, dollar-slashy and triple bodies cannot hide subsequent real input/network/environment reads',()=>{
 const suffix="\nfile('inputs/secret.txt').text\nSystem.getenv('EXTERNAL_INPUT')\n'https://example.invalid'.toURL().text\n";
 const prefixes=[String.raw`def pattern() { return /a\/\/*b/ }`,String.raw`def value = "ends with slash\\"`,String.raw`def value = "quoted \"/* literal */\""`,String.raw`def pattern = $/https://host/* literal */ /$`,String.raw`def body = """
// template text
/* literal block */
"""`];
 for(const prefix of prefixes){const source=prefix+suffix,projection=groovyLexicalProjection(source);assert.ok(projection.text.includes(suffix),prefix);assert.ok(groovyFileIO(source,{}).reads.includes('inputs/secret.txt'),prefix);}
 assert.ok(groovyLexicalProjection(String.raw`def pattern = $/escaped $$ dollar/$`+suffix).unknowns.length,'complex dollar-slashy escapes remain explicitly unknown');
 assert.ok(groovyLexicalProjection('def broken = "unterminated').unknowns.length);
});

test('file writes and single-binding output aliases do not become input reads; escaped/rebound aliases stay inputs',()=>{
 for(const source of ['new File("${params.outdir}/note.txt").text = "done"','def report = file("${params.outdir}/note.txt")\nreport.text = "done"','SENTINEL = file("${workflow.workDir}/blank")\nSENTINEL.text = ""']){const io=groovyFileIO(source,{outdir:'results'});assert.equal(io.reads.length,0);assert.equal(io.writes.length,1);assert.deepEqual(io.unknowns,[]);}
 const read=groovyFileIO('def report = file("inputs/actual.txt")\nprintln report.text',{});assert.deepEqual(read.reads,['inputs/actual.txt']);assert.equal(read.writes.length,0);
 for(const source of ['def report = file(computePath())\nreport.text = "done"','def report = file("${workflow.workDir}/blank")\nconsume(report)','def report = file("${workflow.workDir}/blank")\nreport = another\nreport.text = "done"'])assert.ok(groovyFileIO(source,{}).unknowns.length);
 for(const source of ['new File("inputs").listFiles()','file("https://example.invalid/result").text = "done"','def file(x) { customRead(x) }; file("inputs/state.txt")'])assert.ok(groovyFileIO(source,{}).unknowns.length);
 assert.deepEqual(groovyFileIO('file("inputs/state.txt").text += "more"',{}).reads,['inputs/state.txt']);
});

test('execution identities ignore output contents, hash real reads and keep unsupported dynamic access unknown',async()=>{
 const root=await mkdtemp(join(tmpdir(),'izs-general-io-'));try{
  await mkdir(join(root,'inputs'));await mkdir(join(root,'results'));await writeFile(join(root,'inputs/a.fa'),'>a\nACTG\n');
  const source='import java.nio.file.Path\n// file(non-code, not an input)\nworkflow {\n def isPath = value instanceof Path\n def report = file("${params.outdir}/note.txt")\n report.text = "generated"\n channel.fromPath(params.reads).view()\n}\n';
  await writeFile(join(root,'main.nf'),source);const revision=()=>evidenceRevision(root,'26.04.6','v1',undefined,{mode:'functional',parameters:{reads:'inputs/a.fa',outdir:'results'}}),before=await revision();
  assert.equal(before.executionCoverage?.reusable,true,JSON.stringify(before.executionCoverage));assert.deepEqual(before.executionCoverage?.inputs,['inputs/a.fa']);
  await writeFile(join(root,'results/note.txt'),'old result');await writeFile(join(root,'run.log'),'unrelated');assert.equal(evidenceMatches(before,await revision()),true);
  await writeFile(join(root,'inputs/a.fa'),'>a\nAAAA\n');const input=await revision();assert.equal(evidenceMatches(before,input),false);
  await writeFile(join(root,'main.nf'),source.replace('"generated"','"changed generation"'));assert.equal(evidenceMatches(input,await revision()),false);
  for(const code of ['workflow { file(computePath()).text }','workflow { java.nio.file.Files.readAllBytes(computePath()) }','import custom.Reader\nworkflow { Reader.read() }','workflow { channel.fromPath("https://example.invalid/data.fa") }','workflow { def report = file("${workflow.workDir}/blank"); consume(report) }']){await writeFile(join(root,'main.nf'),code);const unknown=await revision();assert.equal(unknown.executionCoverage?.reusable,false,code);assert.equal(unknown.executionKey,undefined);}
  for(const prefix of [String.raw`def pattern() { return /a\/\/*b/ }`,String.raw`def value = "ends with slash\\"`,String.raw`def pattern = $/https://host/* literal */ /$`,String.raw`def body = """// literal /* */"""`]){await writeFile(join(root,'main.nf'),prefix+"\nworkflow { file('inputs/a.fa').text; System.getenv('EXTERNAL_INPUT') }\n");const result=await revision();assert.ok(result.executionCoverage?.inputs.includes('inputs/a.fa'));assert.equal(result.executionCoverage?.reusable,false);assert.match(result.executionCoverage!.unknowns.join(' '),/dynamic code/);}
 }finally{await rm(root,{recursive:true,force:true});}
});

test('forced stub runs are confined to literal root options, respecting comments, strings and the final boolean assignment',()=>{
 for(const source of [
  '// stubRun = true', '/*\nstubRun = true\n*/', 'stubRun = false', 'stubRun = "true"', 'stubRun = true && false',
  "note = 'stubRun = true'", 'note = """\nstubRun = true\n"""', 'params.stubRun = true',
  'profiles {\n test {\n  stubRun = true\n }\n}', 'stubRun = true\nstubRun = false'
 ])assert.equal(forcedStubRunLine(source),undefined,source);
 assert.equal(forcedStubRunLine("x = '{'\n/* } */\n  stubRun /* override */ = true // on\n"),3);
 assert.equal(forcedStubRunLine('stubRun = false; stubRun=(true);'),1);
 assert.equal(forcedStubRunLine('stubRun =\n true\r\n'),1);
});

test('a project forcing stubs blocks a functional result before launch and excludes previous functional receipts',async t=>{
 const cwd=await mkdtemp(join(tmpdir(),'studio-stub-guard-'));
 t.after(()=>rm(cwd,{recursive:true,force:true}));
 await writeFile(join(cwd,'main.nf'),'workflow {}\n');
 await writeFile(join(cwd,'nextflow.config'),'// project settings\nstubRun = true\n');
 const result=await validate(cwd,'functional');
 assert.equal(result.status,'BLOCKED');
 assert.equal(result.findings[0].kind,'forced_stub_run');
 assert.equal(result.findings[0].path,'nextflow.config');
 assert.equal(result.findings[0].line,2);
 assert.match(result.findings[0].detail,/Choose Stub or disable stubRun/);
 const revision=(mode:string)=>evidenceRevision(cwd,'26.10.5','v2',undefined,{runtime:false,mode});
 const functional=await revision('functional'),stub=await revision('stub');
 assert.equal(functional.executionCoverage?.reusable,false);
 assert.equal(functional.executionKey,undefined);
 assert.ok(functional.executionCoverage?.unknowns.some(item=>item.includes('stubRun')));
 assert.ok(!stub.executionCoverage?.unknowns.some(item=>item.includes('stubRun')));
 // A missing entry avoids launching Nextflow while exercising the requested mode.
 const missing={entry:'absent.nf'};
 assert.match((await validate(cwd,'stub',missing)).findings[0].detail,/absent\.nf/);
 await writeFile(join(cwd,'nextflow.config'),'stubRun = false\n');
 assert.match((await validate(cwd,'functional',missing)).findings[0].detail,/absent\.nf/);
 assert.ok(!(await revision('functional')).executionCoverage?.unknowns.some(item=>item.includes('stubRun')));
});
