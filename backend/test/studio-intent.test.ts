import assert from 'node:assert/strict';
import test from 'node:test';
import {routeScientistMessage,routeStudioTurn} from '../studio/intent.ts';

test('Studio suggestions distinguish building from inspection and deferred edits', () => {
  assert.equal(routeScientistMessage('I have paired-end bacterial sequencing reads. Help me create a workflow to check read quality, assemble the genomes, and produce one summary report per sample.').mode, 'coding');
  assert.equal(routeScientistMessage('Help me adapt the workflow in this project. First explain its current inputs, analysis steps, and outputs so I can describe the change.').mode, 'discussion');
  assert.equal(routeScientistMessage('Review this project for silent workflow errors, including dropped samples, incorrect sample pairing, group mixing, and missing requested outputs.').mode, 'discussion');
});

test('a scientist can move between questions, changes and checks without sticky write access', () => {
  const history: string[] = [];
  for (const [text, expected] of [
    ['What would a workflow that summarizes a list of sample IDs look like?', 'discussion'],
    ['My preference is a sorted report.', 'discussion'],
    ['Okay, implement it.', 'coding'],
    ['Why did you choose that approach?', 'discussion'],
    ['Please change the output format to TSV instead of CSV.', 'coding'],
    ['Can this workflow run with no input files?', 'discussion'],
    ['Could you please run the workflow with the existing fixtures?', 'coding'],
    ['What did the run show?', 'discussion'],
    ['Now rename the output port to `summary`.', 'coding'],
    ['Summarize what changed and leave the files alone.', 'discussion'],
  ]) {
    const route = routeScientistMessage(text, history);
    assert.equal(route.mode, expected, text);
    assert.ok(route.reason);
    history.push(text);
  }
});

test('concrete creation and repair forms allow the existing staged controller', () => {
  for (const text of [
    'Write `main.nf` for this project.',
    'Can you build a DSL2 workflow?',
    'I want you to change the output format.',
    'Edit nextflow.config to set the output directory.',
    'Please fix the error in this module.',
    'Add a validation step to the current pipeline.',
    'The input has a header. Then generate a workflow that skips the first row.',
    'Create a workflow.\n```text\nsample_1\nsample_2\n```',
  ]) assert.equal(routeScientistMessage(text).mode, 'coding', text);
});

test('Auto reserves the fixed entry writer for root workflow creation', () => {
  for (const text of [
    'Build and run a local Nextflow workflow in main.nf for the audit. Generate tiny North.tsv.gz and South.tsv.gz fixtures with gzip locally.',
    'Create a pipeline that uses the imported module.',
    'Write `main.nf` for this project.',
    'Create a named workflow in main.nf with an entry.',
    'Could you build a DSL2 workflow with published files?',
  ]) assert.equal(routeScientistMessage(text).entry, 'create', text);
  assert.equal(routeScientistMessage('OK, implement it.', ['Can a workflow use this table?','I prefer TSV.']).entry, 'create');
  assert.equal(routeScientistMessage('OK, implement it.', ['Can a workflow use this table?','What about this module?']).entry, undefined);
  for (const text of [
    'Build a process to use in my workflow.',
    'Write `modules/loader/main.nf` for a new module.',
    'Create a copy of the pipeline.',
    'Create a workflow in analysis.nf.',
    'Write a named workflow in main.nf for import only.',
    'Write a named workflow called REPORT.',
    'Create a workflow. No entry block.',
    'Build a Nextflow script.',
    'Create a workflow but do not edit anything yet.',
    'How do I build a pipeline?',
  ]) assert.equal(routeScientistMessage(text).entry, undefined, text);
});

test('questions, quoted commands, restrictions and hypothetical actions stay read-only', () => {
  for (const text of [
    'Why did you write main.nf?',
    'What if I run this workflow without a reference?',
    'How do I build the workflow?',
    'Which pipeline should I choose?',
    'Do not write any files. Please describe the workflow.',
    'Build the workflow, but don’t run anything yet.',
    'Run the workflow? No execution, just explain it.',
    'Help me update the code. Read-only for now.',
    'Write a short explanation of this workflow.',
    'My report says “Run the workflow.” Is this safe?',
    'Can you review this?\n> Build a workflow.',
    'Is this valid?\n    Run pipeline.',
    'Could you run me through this workflow?',
    'Run it by me.',
    'Build a script. No writing or running.',
    'Please update me on the workflow.',
    'Create a workflow plan.',
    'Write a workflow, but keep the files untouched.',
    'Run time of the current pipeline?',
    'Build my pipeline. Hold off for now.',
    'Create the workflow. No file changes yet.',
    'Please test me on this script.',
    'Run the workflow. Actually, do not start it.',
    'Update my understanding of this workflow.',
    'Change my output priority to reproducibility.',
    'Please change my stated preference to one report per dataset.',
    'Write a recap of my code.',
    'Debugging notes\n```\nRun the pipeline.\n```',
    'I see this script:\n~~~\nRun the workflow',
    'I have a problem with the output.',
    'Yes.',
    'Go ahead.',
    'Do it.',
  ]) assert.equal(routeScientistMessage(text, ['Create a workflow.']).mode, 'discussion', text);
  assert.equal(routeScientistMessage('Okay, implement it.').mode, 'discussion');
});

test('Auto recognizes additional component and setting requests without forcing a root workflow', () => {
  for (const text of [
    'Import the parsing step from our shared library.',
    'Please reuse these two checks in our module.',
    'Include the helper in our workflow.',
  ]) {
    const route = routeScientistMessage(text);
    assert.equal(route.mode, 'coding', text);
    assert.equal(route.entry, undefined, text);
  }
  for (const text of ['Expose the threshold as a parameter.', 'Make the batch size configurable.']) {
    assert.equal(routeScientistMessage(text).entry, 'preserve', text);
  }
  // An explicit root instruction still takes precedence.
  assert.equal(routeScientistMessage('Reuse these steps in the pipeline. Create main.nf.').entry, 'create');
});

test('Auto leaves quoted, conditional, explanatory and ambiguous requests in discussion', () => {
  for (const text of [
    'What if I make the batch size configurable?',
    'Can you make sense of the report settings?',
    'Could you include the steps in the workflow in your answer?',
    'How do I import a step into this module?',
    'Would you import this component into the project if I asked?',
    'Import error in a workflow module.',
    'Import problem in main.nf',
    'Import failures in my project modules.',
    'Please include the relevant lines of main.nf in your response.',
    'Could you make a table of the input settings?',
    'Could you make a comparison of the output options?',
    'Could you import these two steps from our library? Explain first.',
    'Please make the batch size configurable. Wait until I confirm.',
    'Import the checks into the new workflow. Do not make any alterations.',
    'Import a module?',
    'Import the helper into the workflow. No file modifications.',
    'Please import that check into the pipeline but do not change anything.',
    'Do not import that helper. Use the existing workflow.',
    'I read “Import the step into the workflow.” What does that mean?',
    'Could you make the filter adjustable? Only explain for now.',
    'Please make it a setting.',
    'Reuse these components in the pipeline. Wait for my approval.',
  ]) assert.equal(routeScientistMessage(text, ['Create a workflow.']).mode, 'discussion', text);
});

test('restrictions on the solution do not cancel explicit creation', () => {
  for (const text of [
    'Create a workflow without importing any external modules.',
    'Build a new workflow. Do not reuse the existing module.',
    'Create a workflow without including sample IDs in the report.',
  ]) assert.equal(routeScientistMessage(text).entry, 'create', text);
});

test('a component before an explicit workflow creation is an input, not the deliverable', async () => {
  for (const text of [
    'Use the existing steps to create a workflow.',
    'Please reuse the lab modules to build a new Nextflow workflow.',
    'Import the shared modules and create a pipeline.',
    'Include the two steps and then write main.nf.',
    'Create a workflow that leaves the records unchanged.',
  ]) {
    const result = await routeStudioTurn(text, [], async () => assert.fail(text));
    assert.equal(result.mode, 'coding', text);
    assert.equal(result.entry, 'create', text);
  }
  const history = ['Could a workflow summarize the table?'];
  assert.equal(routeScientistMessage('Create it using lab modules.',history).entry,'create');
  assert.equal((await routeStudioTurn('So create it with those modules.',history,async () => 1)).entry,'create');
  assert.equal(routeScientistMessage('Build it with the module.', ['Could we make a new module?']).entry,undefined);
});

test('edits, module destinations and unchanged deliveries cannot force a new root', async () => {
  for (const text of ['Make a change to the workflow.', 'Make the workflow configurable.']) {
    assert.equal(routeScientistMessage(text).entry,'preserve',text);
  }
  for (const text of [
    'Write the existing workflow to main.nf unchanged.',
    'Write the workflow verbatim.',
    'Use these steps to create a workflow under modules.',
    'Import the library and write a workflow in modules/report.nf.',
    'Reuse these components to build a workflow for import only.',
    'Import these components into the project.',
  ]) assert.equal((await routeStudioTurn(text,[],async () => 1)).entry,undefined,text);
  for (const text of [
    'How do I use these steps to create a workflow?',
    'What if I import these modules and create a pipeline?',
    'Use these steps to build a workflow after I approve.',
    'Use these steps to build a workflow. Explain first.',
    'Use these steps to build a workflow. Do not edit the project.',
    'My notes say “Use these steps to create a workflow.”',
  ]) assert.equal((await routeStudioTurn(text,[],async () => 1)).mode,'discussion',text);
});
