const fs=require('node:fs'),path=require('node:path'),{createWorker}=require('tesseract.js'),crypto=require('node:crypto');
const [images,folder,count,expected='250']=process.argv.slice(2);
const list=fs.readdirSync(images).filter(x=>x.endsWith('.jpg')).sort();
if(!['250','256'].includes(expected)||list.length!==Number(expected))throw Error('Incomplete OCR input');
fs.mkdirSync(folder,{recursive:true});
let n=0;
async function work(){
 const worker=await createWorker('eng');
 await worker.setParameters({tessedit_pageseg_mode:'3'});
 try{for(;;){
   const name=list[n++];if(!name)return;
   const file=path.join(folder,name+'.json');
   if(fs.existsSync(file))continue;
   const bytes=fs.readFileSync(path.join(images,name)),start=Date.now();
   const {data}=await worker.recognize(bytes,{},{blocks:true});
   const blocks=data.blocks.map(b=>({bbox:b.bbox,paragraphs:b.paragraphs.map(p=>({bbox:p.bbox,lines:p.lines.map(l=>({bbox:l.bbox,words:l.words.map(w=>({text:w.text,confidence:w.confidence,bbox:w.bbox,symbols:w.symbols.map(s=>({text:s.text,bbox:s.bbox}))}))}))}))}));
   fs.writeFileSync(file,JSON.stringify({sha256:crypto.createHash('sha256').update(bytes).digest('hex'),ms:Date.now()-start,blocks}),{flag:'wx'});
   if(n%20===0||n<4)console.log(n,name,Date.now()-start,blocks.length);
 }}finally{await worker.terminate()}
}
Promise.all(Array.from({length:Number(count)},work)).catch(e=>{console.error(e);process.exitCode=1})
