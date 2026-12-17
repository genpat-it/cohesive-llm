import {readOwnedFastqRecords} from './fastq-quality-inventory.ts';

const sizes:Record<string,number>={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10};
const sizePattern='([1-9]\\d{0,3}|one|two|three|four|five|six|seven|eight|nine|ten)';
const batchPattern=new RegExp('(?:^|[.!?]\\s+)(Deliver non-overlapping batches of '+sizePattern+' records, keeping a final short batch)(?=\\.|$)','i');
const pairPattern=new RegExp('(?:^|[.!?]\\s+)(Independently partition each ORIGINAL R1/R2 file pair into corresponding chunk files containing '+sizePattern+' read pairs each, retaining a final short chunk)(?=\\.|$)','i');

export function readBatchRequirement(text:string){
 const batch=batchPattern.exec(text);
 if(batch&&/actual trimmed FASTQ files\b/i.test(text)&&/ascending full-read-header order after all files have been read\b/i.test(text)&&
    /Retain duplicate headers and every sequence and quality field\b/i.test(text))
  return {kind:'sorted-batches' as const,quote:batch[1],size:count(batch[2]),
   allowsText:!/\b(?:maps?|dictionar(?:y|ies)|JSON|record\s*:\s*true|text chunks?)\b/i.test(text)};
 const pair=pairPattern.exec(text);
 if(pair&&/\bsynchronized mate boundaries and unchanged read contents\b/i.test(text))
  return {kind:'paired-chunks' as const,quote:pair[1],size:count(pair[2])};
}

function count(text:string){
 return sizes[text.toLowerCase()]??Number(text);
}

const recordFields=['readHeader','readString','qualityHeader','qualityString'];

function completeBatchRecord(value:unknown,allowText:boolean,headers?:ReadonlySet<string>,labels?:ReadonlySet<string>){
 if(typeof value==='string'){
  if(!allowText)return;
  const lines=value.replace(/\r?\n$/,'').split(/\r?\n/);
  if(lines.length!==4)return;
  const [header,sequence,label,quality]=lines;
  if(/^@\S/.test(header)&&label.startsWith('+')&&sequence.length===quality.length&&/^[!-~]+$/.test(sequence)&&/^[!-~]+$/.test(quality))
   return [header.slice(1),sequence,label.slice(1),quality];
  return;
 }
 if(!value||typeof value!=='object'||Array.isArray(value))return;
 const fields=value as Record<string,unknown>;
 const record=recordFields.map(field=>Object.hasOwn(fields,field)?fields[field]:undefined);
 if(!record.every(field=>typeof field==='string'))return;
 const [header,sequence,label,quality]=record as string[];
 return [headers&&header.startsWith('@')&&!headers.has(header)?header.slice(1):header,sequence,
  labels&&label.startsWith('+')&&!labels.has(label)?label.slice(1):label,quality];
}

/** Use only for public complete-record batching that leaves the record representation open. */
export function compareCompleteReadBatches(reference:unknown[],candidate:unknown[],size:number){
 const prepare=(batches:unknown[],allowText:boolean)=>{
  if(!batches.length||!batches.every(Array.isArray))return;
  const records=batches.flat().map(record=>completeBatchRecord(record,allowText));
  if(records.some(record=>!record))return;
  const parsed=records as string[][];
  const validWidths=batches.every((batch,index)=>batch.length===Math.min(size,parsed.length-index*size))&&batches.length===Math.ceil(parsed.length/size);
  const sorted=parsed.every(([header],index)=>index===0||header>=parsed[index-1][0]);
  return {validWidths,sorted,parsed};
 };
 const expected=prepare(reference,false);
 if(!expected?.validWidths||!expected.sorted)return;
 const actual=prepare(candidate,true);
 if(!actual)return;
 const fingerprint=(records:string[][])=>JSON.stringify(records.map(row=>JSON.stringify(row)).sort());
 if(!actual.validWidths||!actual.sorted||fingerprint(actual.parsed)!==fingerprint(expected.parsed))
  return {status:'FAIL' as const,detail:'The batches differ in width, full-header order, or complete FASTQ record multiplicity and field values.'};
 return {status:'PASS' as const,detail:'Complete FASTQ records match in all four fields and multiplicity, with the requested header order and batch widths.'};
}

/** Match only exact standard record fields. Equality at a tie in the header
 * order is checked by record content and multiplicity, independent of order. */
export async function sortedReadBatchDiscrepancy(copy:string,paths:string[],rows:unknown[],size:number,allowText=false){
 const files=await readOwnedFastqRecords(copy,paths);
 if(!files)return;
 const records=files.flat();
 const expected=Math.ceil(records.length/size);
 if(rows.length!==expected)
  return {kind:'count' as const,expected,actual:rows.length,sourceRecords:records.length};
 const lengths=rows.map(batch=>Array.isArray(batch)?batch.length:undefined);
 if(lengths.some(length=>length===undefined))return;
 for(let index=0;index<lengths.length;index++){
  const expectedSize=Math.min(size,records.length-index*size);
  if(lengths[index]!==expectedSize)
   return {kind:'length' as const,index:index+1,expected:expectedSize,actual:lengths[index]};
 }
 const knownHeaders=new Set(records.map(([header])=>header)),knownLabels=new Set(records.map(([, ,label])=>label));
 const projected=(rows as unknown[][]).flat().map(row=>completeBatchRecord(row,allowText,knownHeaders,knownLabels));
 if(!projected.every(row=>row!==undefined))return;
 const jsonRows=(values:string[][])=>values.map(row=>JSON.stringify(row)).sort();
 const actual=jsonRows(projected);
 if(jsonRows(records).some((row,index)=>row!==actual[index]))
  return {kind:'contents' as const,sourceRecords:records.length};
 const index=projected.findIndex(([header],offset)=>offset>0&&header<projected[offset-1][0]);
 if(index>=0)return {kind:'order' as const,index:index+1};
}

function mateId(header:string){
 const [id,description]=header.split(/\s+/,2);
 const mate=/\/(1|2)$/.exec(id);
 const marked=mate?.[1]??/^(1|2):/.exec(description??'')?.[1];
 return {id:mate?id.slice(0,-2):id,marked};
}

/** A bounded subset can disprove a width or pairing invariant. It cannot
 * certify complete delivery, original-file provenance, or the final chunk. */
export async function pairedChunkDiscrepancy(copy:string,rows:unknown[],size:number){
 const first=rows.slice(0,4),last=rows.length>4?rows.slice(Math.max(4,rows.length-4)):[];
 for(const [offset,row] of [...first,...last].entries()){
  if(!Array.isArray(row)||row.length!==3||typeof row[0]!=='string'||typeof row[1]?.__path!=='string'||typeof row[2]?.__path!=='string')continue;
  const index=offset<4?offset:rows.length-last.length+offset-4;
  const records=await readOwnedFastqRecords(copy,[row[1].__path,row[2].__path]);
  if(!records)continue;
  const [left,right]=records;
  const info={row:index+1,key:row[0].slice(0,120),counts:[left.length,right.length]};
  if(left.length!==right.length||left.length===0||left.length>size)return {kind:'size' as const,...info};
  for(let i=0;i<left.length;i++){
   const a=mateId(left[i][0]),b=mateId(right[i][0]);
   if(a.marked==='2'&&b.marked==='1'||a.marked==='1'&&b.marked==='2'&&a.id!==b.id)
    return {kind:'mates' as const,...info,record:i+1};
  }
 }
}
