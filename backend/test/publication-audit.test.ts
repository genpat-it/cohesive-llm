import assert from 'node:assert/strict';
import test from 'node:test';
import {summarizePublicationTrace} from '../src/publication-audit.ts';

const root='/project',work='/project/.izs/validation/check/work';
const publish=(logger:string,source:string,destination:string)=>`Dec-06 09:00:00.001 [Publish] TRACE ${logger} - Publishing file: ${source} -[COPY]-> ${destination}`;

test('publication trace groups the resolved destination and deduplicates repeat attempts',()=>{
 const first=publish('nextflow.processor.PublishDir',work+'/01/first/report.tsv',root+'/reports/report.tsv');
 const second=publish('n.file.FilePublisher',work+'/02/second/part.tsv','/canonical'+root+'/reports/./report.tsv');
 const unique=publish('nextflow.file.FilePublisher',work+'/02/second/report.tsv',root+'/reports/B/report.tsv');
 const outside=publish('nextflow.file.FilePublisher','/elsewhere/report.tsv',root+'/reports/A/report.tsv');
 const roots=[root,'/canonical'+root];
 const report=summarizePublicationTrace([first,second,second,unique,outside].join('\n'),roots);
 assert.deepEqual(report.collisions,[{destination:'reports/report.tsv',sourceCount:2,sources:['.izs/validation/check/work/01/first/report.tsv','.izs/validation/check/work/02/second/part.tsv']}]);
 assert.equal(report.status,'COLLISION');assert.equal(report.observedDestinations,2);
 assert.equal(summarizePublicationTrace([first,first,unique].join('\n'),roots).status,'OBSERVED');
 assert.equal(summarizePublicationTrace(outside,roots).status,'UNVERIFIED');
 assert.equal(summarizePublicationTrace(first,roots,true).status,'UNVERIFIED');
 assert.equal(summarizePublicationTrace([first,second].join('\n'),roots,true).status,'COLLISION');
});
