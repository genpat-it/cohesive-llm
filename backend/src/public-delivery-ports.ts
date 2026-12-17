/** Reviewed paired and complete file-list ports from the pinned IZS sources. */
export const deliveryPorts=[
 {path:'steps/step_1PP_trimming__fastp.nf',symbol:'step_1PP_trimming__fastp',producer:'fastp',sha256:'af9d76f726a41f6e9ce03f254d85ddc61e1953d9abe679c80389e7aa939cc529',binding:'trimmed = fastp(rawreads).trimmed'},
 {path:'steps/step_1PP_trimming__trimmomatic.nf',symbol:'step_1PP_trimming__trimmomatic',producer:'trimmomatic',sha256:'a7f8e48526a61a5b018ec704ebd1961667dd7db6f036fd43e2d9231d5146ff79',binding:'trimmed = trimmomatic(rawreads).fastq'},
];

export function additiveDeliveryPort(source:string,producer:string,name:string){
 if(!/^[A-Za-z_]\w*$/.test(name)||new RegExp(`\\b${name}\\b`).test(source))return;
 const emit=/(\bemit:\s*\n([ \t]+)trimmed[ \t]*\n)(?=})/g;
 const matches=[...source.matchAll(emit)];
 if(matches.length!==1)return;
 return source.replace(emit,(_,original,indent)=>`${original}${indent}${name} = ${producer}.out.qc_reads\n`);
}
