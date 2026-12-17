import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {config} from './config.ts';

export const datasetIdentityAuthority={adapter:'izs.extractKey.dataset.v1',source:'izs/functions/common.nf',symbol:'extractKey',sha256:'cbe1a3d8e2cd2ac3c2ca2d76b8465542b18345e9b223cc5592a8c71f1412b1c5'};
export async function datasetIdentityAuthorityIssue(){
 try{
  const bytes=await readFile(resolve(config.publicSources,datasetIdentityAuthority.source));
  if(createHash('sha256').update(bytes).digest('hex')!==datasetIdentityAuthority.sha256)return 'Dataset identity adapter source changed; revalidate its native authority before use';
 }catch{return 'Pinned dataset identity adapter source is unavailable';}
}

/** Dataset identity only. Execution-ID roles must remain literal. The two
 * accepted encodings follow the pinned public IZS extractKey helper and are
 * independently checked against that helper by native controls. */
export function datasetIdentity(value:unknown,preserveUnknown=false){
 if(typeof value!=='string')throw new Error('Dataset identity must be a string');
 const direct=/^(DS\d+)(\D.*)?$/.exec(value),receipt=/^\d+-(\d+)-[^-]+-.+$/.exec(value);
 if(direct)return direct[1];
 if(receipt)return'DS'+receipt[1];
 if(preserveUnknown&&value.length)return value;
 throw new Error('Value has no supported dataset-identity encoding');
}
