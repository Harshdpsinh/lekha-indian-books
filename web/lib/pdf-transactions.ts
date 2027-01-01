import type { ImportRow } from "./processing";
import { parseBankPositioned, parseCardPositioned } from "./statement-layouts";

export type PdfResult={rows:ImportRow[];issues:string[];format:string;opening_paise?:number|null;closing_paise?:number|null};
type Cell={x:number;s:string};
export type PositionedLine={y:number;cells:Cell[];page?:number};
const DATE=/^\d{1,2}[.\/-]\d{1,2}[.\/-](?:\d{2}|\d{4})$/;
function iso(raw:string):string|null {
 const m=raw.match(/^(\d{1,2})[.\/-](\d{1,2})[.\/-](\d{2}|\d{4})$/);
 if(!m)return null;
 const yr=m[3].length===2?2000+Number(m[3]):Number(m[3]);
 const d=`${yr}-${m[2].padStart(2,"0")}-${m[1].padStart(2,"0")}`;
 const date=new Date(d);
 return !Number.isNaN(date.getTime())&&date.toISOString().slice(0,10)===d?d:null;
}
function paise(text:string):number|null{
 const raw=text.trim().replace(/[₹,\s]/g,"");
 if(!raw||raw==="-"||raw==="--")return null;
 if(!/^\d+(?:\.\d{1,2})?$/.test(raw))return null;
 const v=Math.round(Number(raw)*100);return Number.isSafeInteger(v)?v:null;
}
const TAIL=/\s+(?:₹\s*)?([\d,]+\.\d{2})\s*(Cr|CR|Dr|DR|C|D)?\.?\s*$/;
function tail(text:string){const m=text.match(TAIL);return m?{rest:text.slice(0,m.index).trim(),value:paise(m[1]),suffix:(m[2]||"").toUpperCase()}:null}
const CARD_CREDIT=/PAYMENT RECEIVED|THANK YOU|REFUND|REVERSAL|CASHBACK|CREDIT ADJ|AUTOPAY|BBPS PAYMENT/i;

/** Opening/closing balance printed on the statement (summary lines). */
export function statementBalances(lines:string[],kind:"bank"|"credit_card"|"upi"){
 const find=(re:RegExp)=>{
  for(let i=0;i<lines.length;i++){
   if(!re.test(lines[i]))continue;
   for(const l of [lines[i],lines[i+1]??""]){
    const nums=[...l.matchAll(/(-?[\d,]+\.\d{2})\s*(Cr|CR|Dr|DR)?/g)];
    if(nums.length){const n=nums[nums.length-1];const v=paise(n[1].replace("-",""));if(v===null)continue;const neg=n[1].startsWith("-")||(kind==="bank"&&/DR/i.test(n[2]||""))||(kind==="credit_card"&&/CR/i.test(n[2]||""));return neg?-v:v}
   }
  }
  return null;
 };
 if(kind==="credit_card")return {opening:find(/previous (statement )?balance|opening balance|last statement balance/i),closing:find(/total (amount )?due|closing balance|current balance|total outstanding/i)};
 return {opening:find(/opening balance|balance b\/?f|brought forward/i),closing:find(/closing balance|balance c\/?f|carried forward/i)};
}
const isDate=(text:string)=>DATE.test(text.trim());
const join=(cells:Cell[])=>cells.map(c=>c.s).join(" ").replace(/\s+/g," ").trim();

/** Conservative parser for dated, single-line statement rows (no column geometry). */
export function parsePdfLines(lines:string[],kind:"bank"|"credit_card"|"upi"):PdfResult{
 const all=lines.map(x=>x.replace(/\s+/g," ").trim()).filter(Boolean);
 const intro=all.slice(0,100).join(" ").toLowerCase();
 const bank=/(debit|withdrawal)/.test(intro)&&/(credit|deposit)/.test(intro)&&/balance/.test(intro);
 const card=kind==="credit_card"&&/(statement|card|transaction)/.test(intro);
 if(!bank&&!card)return {rows:[],issues:["Unrecognized PDF statement layout. No transactions imported."],format:"unrecognized"};
 const rows:ImportRow[]=[],issues:string[]=[];let skipped=0;
 const bal=statementBalances(all,kind);let prevBalance:number|null=bal.opening;
 for(const line of all){
  const m=line.match(/^(?:\d+\s+)?(\d{1,2}[.\/-]\d{1,2}[.\/-](?:\d{2}|\d{4}))\s+(.+)$/);
  if(!m)continue;
  const date=iso(m[1]);if(!date){skipped++;continue}
  if(rows.length&&rows[rows.length-1].balance_paise!=null)prevBalance=rows[rows.length-1].balance_paise!;
  const amounts:number[]=[];let rest=m[2];let lastSuffix="";
  for(let n=0;n<(bank?3:1);n++){const x=tail(rest);if(!x||x.value===null)break;if(n===0)lastSuffix=x.suffix;rest=x.rest;amounts.unshift(x.value)}
  if(!rest||/^(opening|closing|balance|total)/i.test(rest))continue;
  if(bank&&amounts.length===3){
   const [debit,credit]=amounts;
   if((debit>0)===(credit>0)){skipped++;continue}
   rows.push({txn_date:date,description:rest,amount_paise:debit||credit,direction:credit>0?"credit":"debit",reference:null,balance_paise:amounts[2]});
  }else if(bank&&amounts.length===2&&prevBalance!==null){
   // Two numbers: amount + running balance. Direction from the balance movement.
   const [amount,balance]=amounts;const delta=balance-prevBalance;
   if(Math.abs(delta)!==amount){skipped++;prevBalance=balance;continue}
   rows.push({txn_date:date,description:rest,amount_paise:amount,direction:delta>0?"credit":"debit",reference:null,balance_paise:balance});
  }else if(card&&amounts.length===1&&amounts[0]>0){
   rows.push({txn_date:date,description:rest,amount_paise:amounts[0],direction:lastSuffix==="CR"||lastSuffix==="C"||CARD_CREDIT.test(rest)?"credit":"debit",reference:null});
  }else skipped++;
 }
 if(skipped)issues.push(skipped+" dated rows were ambiguous and skipped.");
 if(rows.length)issues.push("PDF table interpretation requires comparison against source statement balances.");
 if(!rows.length)issues.push("No transactions recognised in this statement layout.");
 return {rows,issues,format:bank?"bank-three-column":"credit-card",opening_paise:bal.opening,closing_paise:bal.closing};
}

function headerPosition(lines:PositionedLine[],terms:RegExp):number|null{
 const c=lines.flatMap(l=>l.cells).find(c=>terms.test(c.s.toLowerCase()));
 return c?c.x:null;
}

/** Structured bank statement parsing by PDF text x-coordinates.
 * It preserves direction only when explicit withdrawal/deposit columns can be found.
 * Any ambiguity is an exception requiring review, never a guessed transaction.
 */
export function parsePositionedBank(lines:PositionedLine[]):PdfResult{
 const withdrawal=headerPosition(lines,/^(withdrawal|debit)(\s|$)/i);
 const deposit=headerPosition(lines,/^(deposit|credit)(\s|$)/i);
 const balance=headerPosition(lines,/^(balance)(\s|$)/i);
 if(withdrawal===null||deposit===null||balance===null||!(withdrawal<deposit&&deposit<balance)){
  return {rows:[],issues:["Bank statement requires withdrawal, deposit and balance columns with text positions."],format:"unrecognized"};
 }
 const debitBoundary=(withdrawal+deposit)/2,creditBoundary=(deposit+balance)/2;
 let prevBalance:number|null=null,lastBalance:number|null=null,firstBalance:{balance:number;debit:number;credit:number}|null=null;
 const rows:ImportRow[]=[],issues:string[]=[];let dated=0,skipped=0;
 type Item={date:string;desc:string[];debit:number|null;credit:number|null;balance:number|null};
 let current:Item|null=null;
 const finish=()=>{
  if(!current)return;
  const d=current,description=d.desc.join(" ").replace(/\s+/g," ").trim();
  if(!description||/^(opening|closing|balance|total|b\/f|c\/f)\b/i.test(description)){if(/^(opening|b\/f|balance b)/i.test(description)&&d.balance!==null)prevBalance=d.balance;current=null;return}
  let debit=d.debit??0,credit=d.credit??0;
  // Running balance is the most reliable signal for direction when it is printed.
  if(d.balance!==null&&prevBalance!==null){
   const delta=d.balance-prevBalance,amount=debit||credit;
   if(amount&&Math.abs(delta)===amount){debit=delta<0?amount:0;credit=delta>0?amount:0}
  }
  if(d.balance!==null){if(firstBalance===null)firstBalance={balance:d.balance,debit,credit};prevBalance=d.balance;lastBalance=d.balance}
  if((debit>0)===(credit>0)){skipped++;current=null;return}
  rows.push({txn_date:d.date,description,amount_paise:debit||credit,direction:credit>0?"credit":"debit",reference:null,balance_paise:d.balance});
  current=null;
 };
 for(const line of lines){
  const ordered=[...line.cells].sort((a,b)=>a.x-b.x);
  const token=ordered.find(c=>isDate(c.s));
  if(token){
   finish();dated++;
   const date=iso(token.s);if(!date){skipped++;continue}
   current={date,desc:[],debit:null,credit:null,balance:null};
   for(const c of ordered){
    if(c.x<=token.x||isDate(c.s))continue;
    if(c.x<withdrawal-8){current.desc.push(c.s);continue}
    const value=paise(c.s);
    if(value===null)continue;
    if(c.x<debitBoundary)current.debit=value;
    else if(c.x<creditBoundary)current.credit=value;
    else current.balance=value;
   }
   continue;
  }
  if(!current)continue;
  // Some statements wrap narration on subsequent lines. Only collect positioned narration,
  // never column numbers/header fragments.
  for(const c of ordered){if(c.x>90&&c.x<withdrawal-8&&!/^(total|opening|closing|s no\.?|transaction remarks)$/i.test(c.s))current.desc.push(c.s)}
 }
 finish();
 if(dated>rows.length)issues.push((dated-rows.length)+" dated rows were skipped because withdrawal/deposit could not be distinguished.");
 if(skipped&&dated===rows.length)issues.push(skipped+" rows skipped.");
 if(rows.length)issues.push("Review PDF transaction directions and reconcile source opening/closing balance before finalising.");
 if(!rows.length)issues.push("No safely recognized bank transactions. Check statement headings or upload CSV/XLSX.");
 const fb=firstBalance as {balance:number;debit:number;credit:number}|null;
 const opening=fb?fb.balance-fb.credit+fb.debit:null;
 return {rows,issues,format:"bank-positioned-columns",opening_paise:opening,closing_paise:lastBalance};
}

/** Text of every page grouped into lines by y, as Lekha reads it (also used by tests). */
export async function readPdfLines(data:Uint8Array,password?:string):Promise<{textLines:string[];positioned:PositionedLine[]}>{
 const pdfjs=await import("pdfjs-dist/legacy/build/pdf.mjs");
 if(typeof window!=="undefined")pdfjs.GlobalWorkerOptions.workerSrc="/pdf.worker.min.mjs";
 const task=pdfjs.getDocument({data,password:password||undefined,isEvalSupported:false,verbosity:0});
 let pdf:Awaited<typeof task.promise>;
 try{pdf=await task.promise}catch(e){
  if(e instanceof Error&&(e.name==="PasswordException"||/password/i.test(e.message)))throw new Error("PASSWORD_REQUIRED: Enter the PDF password and retry.");
  throw e;
 }
 if(pdf.numPages>60){await pdf.destroy();throw new Error("PDF exceeds 60-page limit. Split statement into smaller files.")}
 const textLines:string[]=[],positioned:PositionedLine[]=[];
 try{
  for(let p=1;p<=pdf.numPages;p++){
   const page=await pdf.getPage(p),text=await page.getTextContent();
   const ylines=new Map<number,Cell[]>();
   for(const item of text.items){
    if(!("str" in item)||!item.str.trim())continue;
    const y=Math.round(item.transform[5]/3)*3;
    const arr=ylines.get(y)??[];
    arr.push({x:item.transform[4],s:item.str.trim()});ylines.set(y,arr);
   }
   for(const [y,cells] of [...ylines].sort((a,b)=>b[0]-a[0])){
    const sorted=cells.sort((a,b)=>a.x-b.x);
    textLines.push(join(sorted));positioned.push({y,cells:sorted,page:p});
   }
  }
 }finally{await pdf.destroy()}
 return {textLines,positioned};
}

export async function parsePdf(file:File,kind:"bank"|"credit_card"|"upi",password?:string):Promise<PdfResult>{
 const {textLines,positioned}=await readPdfLines(new Uint8Array(await file.arrayBuffer()),password);
 return parsePdfText(textLines,positioned,kind);
}

/** Layout-aware parsers first; the older generic readers only when they find nothing. */
export function parsePdfText(textLines:string[],positioned:PositionedLine[],kind:"bank"|"credit_card"|"upi"):PdfResult{
 if(!textLines.join("").trim())return {rows:[],issues:["No text found in this PDF. Scanned/image PDFs need OCR, which is not supported yet."],format:"no-text"};
 const printed=statementBalances(textLines,kind);
 if(kind==="credit_card"){
  const card=parseCardPositioned(positioned);
  if(card.rows.length)return {...card,opening_paise:card.opening_paise??printed.opening,closing_paise:card.closing_paise??printed.closing};
 }else{
  const bank=parseBankPositioned(positioned);
  if(bank.rows.length)return {...bank,opening_paise:printed.opening??bank.opening_paise,closing_paise:printed.closing??bank.closing_paise};
 }
 if(kind==="bank"||kind==="upi"){
  const result=parsePositionedBank(positioned);
  if(result.rows.length)return {...result,opening_paise:printed.opening??result.opening_paise,closing_paise:printed.closing??result.closing_paise};
  const plain=parsePdfLines(textLines,kind);
  if(plain.rows.length)return plain;
  return {rows:[],issues:[...result.issues,...plain.issues],format:"unrecognized"};
 }
 return parsePdfLines(textLines,kind);
}
