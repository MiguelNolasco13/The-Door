import React,{useEffect,useMemo,useRef,useState} from "react";
import {createRoot} from "react-dom/client";
import { onAuthStateChanged, signInWithPopup, GoogleAuthProvider, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut } from "firebase/auth";
import { doc, getDoc, onSnapshot, setDoc, serverTimestamp, collection, getDocs, addDoc, updateDoc, deleteDoc, query, orderBy, limit, where } from "firebase/firestore";
import { ref as storageRef, uploadString, getDownloadURL } from "firebase/storage";
import { auth, db, storage } from "./firebase.js";
import QRCode from "qrcode";
import {Html5Qrcode,Html5QrcodeSupportedFormats} from "html5-qrcode";
import {PackagePlus,ScanLine,Users,History,Truck,MapPin,Trash2,Send,Search,Home,LogOut,Plus,CheckCircle2,Clock,ChevronRight,Pencil,UserPlus,MessageSquare,Building2,ShieldCheck,Wallet,CalendarDays,RefreshCw,Mail,Menu,X,Upload} from "lucide-react";
import "./styles.css";
import brandIcon from "./the-door-icon.png";

const initial={residents:[],couriers:[],orders:[],correspondences:[]};
// Mantém no Firestore apenas URLs do Firebase Storage; data URLs locais não são persistidas.
function stripPhotos(value){const keepRemote=(item)=>{const {photo,photoRef,...rest}=item||{};if(photoRef)return {...rest,photo:photoRef};return photo&&(/^https?:\/\//i.test(photo)||/^firestore-photo:/i.test(photo))?{...rest,photo}:rest;};return {residents:value.residents||[],couriers:value.couriers||[],orders:(value.orders||[]).map(keepRemote),correspondences:(value.correspondences||[]).map(keepRemote)};}
function mergeLocalPhotos(cloud,current){return {...cloud,orders:(cloud.orders||[]).map(o=>o.photo?o:((current.orders||[]).find(x=>x.id===o.id&&x.photo)?{...o,photo:(current.orders||[]).find(x=>x.id===o.id).photo}:o)),correspondences:(cloud.correspondences||[]).map(c=>c.photo?c:((current.correspondences||[]).find(x=>x.id===c.id&&x.photo)?{...c,photo:(current.correspondences||[]).find(x=>x.id===c.id).photo}:c))};}
async function compressPhotoForFirestore(dataUrl,maxBytes=135*1024){
 const image=new Image();
 await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(new Error("PHOTO_DECODE_FAILED"));image.src=dataUrl;});
 const canvas=document.createElement("canvas");
 const scale=Math.min(1,1500/Math.max(image.width,image.height));
 canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
 const ctx=canvas.getContext("2d");ctx.drawImage(image,0,0,canvas.width,canvas.height);
 let quality=.72,result=canvas.toDataURL("image/jpeg",quality);
 while(Math.ceil((result.length-"data:image/jpeg;base64,".length)*.75)>maxBytes&&quality>.35){quality-=.08;result=canvas.toDataURL("image/jpeg",quality);}
 if(Math.ceil((result.length-"data:image/jpeg;base64,".length)*.75)>maxBytes)throw new Error("PHOTO_TOO_LARGE_FOR_FIRESTORE");
 return result;
}
async function persistPhoto(dataUrl,condominioId,category,itemId){
 if(!dataUrl)return "";
 if(/^https?:\/\//i.test(dataUrl)||/^firestore-photo:/i.test(dataUrl))return dataUrl;
 const path=`condominios/${condominioId}/${category}/${itemId}.jpg`;
 try{
  if(!storage)throw new Error("FIREBASE_STORAGE_NOT_CONFIGURED");
  const target=storageRef(storage,path);
  await uploadString(target,dataUrl,"data_url",{contentType:"image/jpeg"});
  return await getDownloadURL(target);
 }catch(storageError){
  console.warn("Firebase Storage indisponível; tentando salvar foto no Firestore.",storageError);
  const compressed=await compressPhotoForFirestore(dataUrl);
  const photoDocId=`${category}_${itemId}`;
  await setDoc(doc(db,"condominios",condominioId,"fotos",photoDocId),{photo:compressed,category,itemId,updatedAt:serverTimestamp()});
  return `firestore-photo:${photoDocId}`;
 }
}
async function hydrateFirestorePhotos(value,condominioId){
 const hydrate=async item=>{
  const photo=item?.photo||"";
  if(!photo.startsWith("firestore-photo:"))return item;
  const photoDocId=photo.slice("firestore-photo:".length);
  const snap=await getDoc(doc(db,"condominios",condominioId,"fotos",photoDocId));
  return snap.exists()?{...item,photo:snap.data().photo||"",photoRef:photo}:{...item,photo:"",photoRef:photo};
 };
 const [orders,correspondences]=await Promise.all([Promise.all((value.orders||[]).map(hydrate)),Promise.all((value.correspondences||[]).map(hydrate))]);
 return {...value,orders,correspondences};
}


function uid(p="id"){return p+"-"+Date.now()+"-"+Math.random().toString(36).slice(2,7)}
function normalizeEmail(email){return String(email||"").trim().toLowerCase()}
function normalizeImportText(v){return String(v||"").replace(/\u00a0/g," ").replace(/\s+/g," ").trim();}
function normalizePhone(v){let digits=String(v||"").replace(/\D/g,"");if(!digits)return "";if(digits.startsWith("00"))digits=digits.slice(2);if(digits.startsWith("55")&&digits.length>=12)digits=digits.slice(0,13);return digits;}
function extractPhones(text){
 const raw=String(text||"");
 const matches=raw.match(/(?:\+?55[\s().-]*)?(?:\(?\d{2}\)?[\s().-]*)?(?:9[\s.-]*)?\d{4,5}[\s.-]?\d{4,5}/g)||[];
 return [...new Set(matches.map(normalizePhone).filter(x=>(x.length===10||x.length===11||x.length===12||x.length===13)&&!/^\d{8,9}$/.test(x)))];
}
function residentImportKey(r){const name=normalizeOCRText(r?.name);const block=normalizeOCRText(r?.block).replace(/^BLOCO\s*/i,"").replace(/^0+/,"");const apt=normalizeOCRText(r?.apt).replace(/^0+/,"");return [name,block,apt].join("|");}
function parseResidentLine(line){
 const clean=normalizeImportText(line);
 if(!clean||/^CADASTRO MORADORES/i.test(clean)||/^NOME\s+Bloco/i.test(clean)||/^BLOCO\s+\d+\s*$/i.test(clean))return null;
 const m=clean.match(/^(.*?)\s+BLOCO\s+(\d{1,2})\s+([A-Z0-9][A-Z0-9-]{0,7})(?:\s+(.*))?$/i);
 if(!m)return null;
 const name=normalizeImportText(m[1]);
 if(!name||name.length<3||/^BLOCO$/i.test(name)||/^CAIXA$/i.test(name))return null;
 const rest=normalizeImportText(m[4]||"");
 const phones=extractPhones(rest);
 const email=(rest.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)||[])[0]||"";
 const relationshipTerms=["PROPRIETÁRIO","PROPRIETÁRIA","INQUILINO","INQUILINA","ESPOSO","ESPOSA","FILHO","FILHA","MÃE","PAI","IRMÃO","IRMÃ","NETO","NETA","NOIVO","NOIVA","NAMORADO","NAMORADA","SOBRINHO","SOBRINHA","NORA","GENRO","MORADOR","MORADORA","FAMÍLIA","AMIGO","AMIGA","SOGRO","SOGRA","COMPANHEIRO","COMPANHEIRA"];
 const rel=relationshipTerms.find(term=>new RegExp(`\\b${term.replace(/[ÁÉÍÓÚÃÕÇ]/g,'.')}\\b`,'i').test(rest))||"";
 return {name,block:m[2],apt:m[3],phone:phones[0]||"",phoneAlt:phones.slice(1).join(","),relationship:rel,email,street:"",quadra:""};
}
function parseResidentRowsFromPdfLines(lines){
 const residents=[];const warnings=[];
 for(let i=0;i<lines.length;i++){
  const line=normalizeImportText(lines[i]);if(!line)continue;
  const normalized=normalizeOCRText(line);
  if(/SE MUDOU|NAO MORA NINGUEM|NAO MORA|MUDOU-SE/.test(normalized)){warnings.push(line);continue;}
  const r=parseResidentLine(line);if(!r)continue;
  // Só considera continuação imediatamente adjacente, nunca carrega telefone entre moradores/páginas.
  const next=normalizeImportText(lines[i+1]||"");
  if(next&&!/\bBLOCO\s+\d+/i.test(next)&&!/CADASTRO|VEICULO|PLACA|TAG|E-?MAIL|VISITANTE/i.test(normalizeOCRText(next))){
   const extra=extractPhones(next);
   const letters=normalizeOCRText(next).replace(/\d/g,"").trim();
   if(extra.length&&letters.length<=22){r.phone=r.phone||extra[0];r.phoneAlt=[r.phoneAlt,...extra.filter(x=>x!==r.phone)].filter(Boolean).join(",");i++;}
  }
  residents.push(r);
 }
 return {residents,warnings};
}
async function extractResidentsFromPdf(file){
 const pdfjs=await import("pdfjs-dist/legacy/build/pdf.mjs");
 const workerUrl=new URL("pdfjs-dist/legacy/build/pdf.worker.mjs",import.meta.url).toString();
 pdfjs.GlobalWorkerOptions.workerSrc=workerUrl;
 const buffer=await file.arrayBuffer();
 const pdf=await pdfjs.getDocument({data:buffer}).promise;
 const lines=[];
 for(let i=1;i<=pdf.numPages;i++){
  const page=await pdf.getPage(i); const content=await page.getTextContent(); const items=content.items||[];
  const rows=[];
  for(const item of items){
   const y=Number(item.transform?.[5]||0); let row=rows.find(r=>Math.abs(r.y-y)<=1.5);
   if(!row){row={y,items:[]};rows.push(row);} row.items.push(item);
  }
  rows.sort((a,b)=>b.y-a.y);
  for(const row of rows){
   row.items.sort((a,b)=>(a.transform?.[4]||0)-(b.transform?.[4]||0));
   const text=row.items.map(x=>x.str||"").join(" ");
   if(text.trim())lines.push(text);
  }
 }
 const parsed=parseResidentRowsFromPdfLines(lines);
 return {residents:parsed.residents||[],warnings:parsed.warnings||[],sourceLines:lines.length};
}
function parseResidentsCsv(text){
 const lines=String(text||"").split(/\r?\n/).filter(Boolean);
 if(!lines.length)return {residents:[],warnings:[],sourceLines:0};
 const delimiter=lines[0].includes(";")?";":",";
 const headers=lines[0].split(delimiter).map(h=>normalizeImportText(h).toLowerCase());
 const idx=(names)=>{for(const n of names){const i=headers.findIndex(h=>h===n||h.includes(n));if(i>=0)return i}return -1};
 const ni=idx(["nome"]),bi=idx(["bloco"]),ai=idx(["apto","apartamento"]),pi=idx(["contato","telefone","whatsapp"]),ri=idx(["grau","parentesco"]),ei=idx(["e-mail","email"]),ci=idx(["cpf"]),mi=idx(["modelo","carro","veiculo"]),coi=idx(["cor","cor do carro"]),pli=idx(["placa"]);
 const residents=[],warnings=[];
 lines.slice(1).forEach(line=>{
  const c=line.split(delimiter).map(normalizeImportText); const name=c[ni]||""; const normalized=normalizeOCRText(line);
  if(/SE MUDOU|NAO MORA NINGUEM|NAO MORA|MUDOU-SE/.test(normalized)){warnings.push(line);return;}
  if(!name){warnings.push(line);return;}
  residents.push({name,block:c[bi]||"",apt:c[ai]||"",phone:normalizePhone(c[pi]||""),relationship:c[ri]||"",email:c[ei]||"",cpf:c[ci]||"",carModel:c[mi]||"",carColor:c[coi]||"",plate:(c[pli]||"").toUpperCase(),street:"",quadra:""});
 });
 return {residents,warnings,sourceLines:lines.length-1};
}
function mergeResidentRecords(list){
 const map=new Map();
 for(const r of list){const key=residentImportKey(r);if(!key.replace(/\|/g,""))continue;const old=map.get(key);
  if(!old){map.set(key,{...r});continue;}
  map.set(key,{...old,...Object.fromEntries(Object.entries(r).filter(([k,v])=>v!==""&&v!==null&&v!==undefined)),phone:r.phone||old.phone||"",phoneAlt:[old.phoneAlt,r.phoneAlt].filter(Boolean).join(","),email:r.email||old.email||"",relationship:r.relationship||old.relationship||"",cpf:r.cpf||old.cpf||"",carModel:r.carModel||old.carModel||"",carColor:r.carColor||old.carColor||"",plate:r.plate||old.plate||""});
 }
 return [...map.values()];
}
function dedupeResidents(list){return mergeResidentRecords(list);}
// Integração preparada para leitura inteligente de etiquetas.
// O endpoint deve receber { image: "data:image/..." } e retornar JSON com, por exemplo:
// { tracking, carrier, recipientName, confidence }. A chave de API fica no servidor, nunca no navegador.
const AI_LABEL_ENDPOINT=import.meta.env.VITE_AI_LABEL_ENDPOINT||"";
let tesseractPromise=null;
function loadTesseract(){
 if(window.Tesseract)return Promise.resolve(window.Tesseract);
 if(tesseractPromise)return tesseractPromise;
 tesseractPromise=new Promise((resolve,reject)=>{
  const existing=document.querySelector('script[data-the-door-tesseract]');
  if(existing){existing.addEventListener("load",()=>resolve(window.Tesseract));existing.addEventListener("error",()=>reject(new Error("TESSERACT_LOAD_FAILED")));return}
  const script=document.createElement("script");
  script.src="https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";
  script.async=true;script.dataset.theDoorTesseract="1";
  script.onload=()=>window.Tesseract?resolve(window.Tesseract):reject(new Error("TESSERACT_NOT_AVAILABLE"));
  script.onerror=()=>reject(new Error("TESSERACT_LOAD_FAILED"));
  document.head.appendChild(script);
 });
 return tesseractPromise;
}
function extractTracking(text){
 const clean=String(text||"").toUpperCase().replace(/[^A-Z0-9\n ]/g," ");
 const labeled=clean.match(/(?:TRACKING|RASTREIO|CODIGO|C[ÓO]DIGO|OBJETO)[\s:#-]*([A-Z]{2}\d{8,12}[A-Z]{2})/i);
 if(labeled?.[1])return labeled[1];
 const candidates=clean.match(/\b[A-Z]{2}\d{8,12}[A-Z]{2}\b/g)||[];
 return candidates.sort((a,b)=>b.length-a.length)[0]||"";
}
// Leitura complementar de QR Codes e códigos de barras presentes na fotografia.
// Quando a API nativa não existe, o OCR continua ativo sem interromper o fluxo.
async function detectBarcodesFromImage(image){
 if(typeof window==="undefined" || !("BarcodeDetector" in window)){
  return {supported:false,values:[],message:"Este navegador não oferece leitura nativa de códigos nesta imagem. A leitura OCR continua ativa."};
 }
 try{
  const supported=typeof window.BarcodeDetector.getSupportedFormats==="function"?await window.BarcodeDetector.getSupportedFormats():["qr_code","code_128","code_39","ean_13","ean_8","itf","upc_a","upc_e","codabar","data_matrix","pdf417","aztec"];
  const preferred=["qr_code","code_128","code_39","ean_13","ean_8","itf","upc_a","upc_e","codabar","data_matrix","pdf417","aztec"];
  const formats=preferred.filter(format=>supported.includes(format));
  if(!formats.length)return {supported:false,values:[],message:"Nenhum formato de código compatível foi encontrado neste navegador."};
  const detector=new window.BarcodeDetector({formats});
  const blob=await (await fetch(image)).blob();
  const bitmap=await createImageBitmap(blob);
  try{
   const detected=await detector.detect(bitmap); const values=[];
   for(const item of detected||[]){const value=String(item.rawValue||"").trim();if(value&&!values.some(x=>x.value===value))values.push({value,format:item.format||"desconhecido"});}
   return {supported:true,values,message:values.length?"Código(s) lido(s) na imagem.":"Nenhum QR Code ou código de barras foi localizado na imagem."};
  }finally{bitmap.close?.();}
 }catch(error){return {supported:true,values:[],message:"Não foi possível ler os códigos desta foto. Confira a imagem e use a conferência manual.",error:String(error?.message||error)};}
}
function barcodeTrackingCandidate(values){
 const strong=/^(?:[A-Z]{2}\d{8,12}[A-Z]{2}|AJ\d{10,20}|[A-Z]{2,4}\d{10,22})$/i;
 const matches=(values||[]).filter(item=>strong.test(String(item.value||"").replace(/\s+/g,"")));
 return matches.length===1?String(matches[0].value).replace(/\s+/g,"").toUpperCase():"";
}

function extractInvoice(text){
 const raw=String(text||"");
 const labeled=raw.match(/(?:NOTA\s*FISCAL|NF|N[.º°]?\s*FISCAL)[\s:#-]*([0-9]{4,20})/i);
 return labeled?.[1]||"";
}
function normalizeOCRText(value){
 return String(value||"").toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^A-Z0-9 ]/g," ").replace(/\s+/g," ").trim();
}
function matchesSearch(value,term){const q=normalizeOCRText(term);if(!q)return true;return normalizeOCRText(typeof value==="string"?value:JSON.stringify(value)).includes(q);}
function levenshtein(a,b){
 a=String(a||""); b=String(b||"");
 if(a===b)return 0;
 if(!a.length)return b.length;
 if(!b.length)return a.length;
 const prev=Array.from({length:b.length+1},(_,i)=>i);
 for(let i=1;i<=a.length;i++){
  const cur=[i];
  for(let j=1;j<=b.length;j++)cur[j]=Math.min(cur[j-1]+1,prev[j]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));
  for(let j=0;j<cur.length;j++)prev[j]=cur[j];
 }
 return prev[b.length];
}
function tokenSimilarity(a,b){
 a=normalizeOCRText(a); b=normalizeOCRText(b);
 if(!a||!b)return 0;
 if(a===b)return 1;
 if(a.includes(b)||b.includes(a))return Math.min(a.length,b.length)/Math.max(a.length,b.length);
 return 1-(levenshtein(a,b)/Math.max(a.length,b.length));
}
function detectCarrier(text){
 const t=normalizeOCRText(text).toLowerCase();
 const carriers=[
  ["Correios",["correios","sedex","pac"]],["Mercado Livre",["mercado livre","mercadolivre","meli"]],
  ["Shopee",["shopee"]],["Amazon",["amazon"]],["Shein",["shein"]],["TikTok Shop",["tiktok shop","tiktok"]],
  ["Temu",["temu"]],["Jadlog",["jadlog"]],["Loggi",["loggi"]],["Total Express",["total express"]],
  ["J&T Express",["j&t","j&t express"]]
 ];
 return carriers.find(([name,terms])=>terms.some(term=>t.includes(term)))?.[0]||"";
}
function extractPrintedRecipient(text){
 const raw=String(text||"").replace(/\r/g,"");
 const patterns=[
  /(?:DESTINATARIO|DESTINATÁRIO|RECEBEDOR|NOME DO DESTINATARIO|NOME)\s*[:\-]?\s*([^\n]{4,90})/i,
  /(?:SHIP TO|DELIVER TO)\s*[:\-]?\s*([^\n]{4,90})/i
 ];
 for(const pattern of patterns){
  const m=raw.match(pattern);
  if(m?.[1]){
   const value=m[1].replace(/\s+/g," ").replace(/[|]+/g," ").trim();
   if(value.length>=4&&!/CPF|CNPJ|ENDERECO|CEP|RUA|AVENIDA/i.test(value))return value;
  }
 }
 return "";
}
function residentAliases(resident){
 const aliases=Array.isArray(resident?.recipientAliases)?resident.recipientAliases:[];
 return aliases.map(x=>String(x||"").trim()).filter(Boolean);
}
function nameMatchesResident(name,resident){
 const target=normalizeOCRText(name);
 if(!target||!resident)return 0;
 const candidates=[resident.name,...residentAliases(resident)].filter(Boolean);
 return Math.max(0,...candidates.map(candidate=>tokenSimilarity(target,candidate)));
}
function residentsAtUnit(residents,block,apt){
 const b=normalizeOCRText(block),a=normalizeOCRText(apt);
 if(!b||!a)return [];
 return (residents||[]).filter(r=>normalizeOCRText(r.block)===b&&normalizeOCRText(r.apt)===a);
}
function extractUnitFromText(text){
 const t=normalizeOCRText(text);
 const blockMatch=t.match(/\b(?:BLOCO|BL|BLOCK)\s*[:#.-]?\s*([A-Z0-9]{1,6})\b/);
 const aptMatch=t.match(/\b(?:APTO|APT|APARTAMENTO|AP|UNIDADE|UNID)\s*[:#.-]?\s*([A-Z0-9]{1,8})\b/);
 if(blockMatch?.[1]&&aptMatch?.[1])return {block:blockMatch[1],apt:aptMatch[1],source:"printed-label",confidence:"medium"};
 const compact=t.match(/(?:^|\s)(\d{1,2})\s*[-/]\s*(\d{3,4})(?:\s|$)/);
 if(compact)return {block:compact[1],apt:compact[2],source:"numeric-candidate-review",confidence:"low"};
 return {block:blockMatch?.[1]||"",apt:aptMatch?.[1]||"",source:"not-found",confidence:"none"};
}
function extractCorrespondenceType(text){
 const t=normalizeOCRText(text);
 if(/\bAR\b|AVISO DE RECEBIMENTO/.test(t))return "AR";
 if(/CORRESPONDENCIA REGISTRADA|REGISTRADA/.test(t))return "Correspondência registrada";
 if(/DOCUMENTO|DOCUMENTOS/.test(t))return "Documento";
 return "Carta";
}
function extractSender(text){
 const raw=String(text||"").replace(/\r/g,"");
 const m=raw.match(/(?:REMETENTE|DE)\s*[:\-]?\s*([^\n]{3,80})/i);
 return m?.[1]?.replace(/\s+/g," ").trim()||"";
}
function scoreResidentAgainstLabel(resident,text){
 const t=normalizeOCRText(text);
 const name=normalizeOCRText(resident?.name);
 if(!name)return 0;
 let score=0;
 if(t.includes(name))score+=0.82;
 const nameTokens=name.split(" ").filter(x=>x.length>=3);
 const ocrTokens=t.split(" ").filter(x=>x.length>=3);
 if(nameTokens.length&&ocrTokens.length){
  let total=0;
  for(const nt of nameTokens){
   let best=0;
   for(const ot of ocrTokens)best=Math.max(best,tokenSimilarity(nt,ot));
   total+=best;
  }
  score+=Math.min(.58,(total/nameTokens.length)*.58);
 }
 const unit=extractUnitFromText(text);
 if(unit.block&&normalizeOCRText(resident.block)===unit.block)score+=.16;
 if(unit.apt&&normalizeOCRText(resident.apt)===unit.apt)score+=.20;
 return Math.min(1,score);
}
function findResidentFromLabel(residents,text){
 const ranked=(residents||[]).map(r=>({resident:r,score:scoreResidentAgainstLabel(r,text)})).sort((a,b)=>b.score-a.score);
 const best=ranked[0];
 return best&&best.score>=0.52?best:null;
}
function preprocessOCRImage(image,mode){
 return new Promise((resolve,reject)=>{
  const img=new Image(); img.onload=()=>{
   const max=2200, scale=Math.min(1.6,max/Math.max(img.width,img.height));
   const w=Math.max(1,Math.round(img.width*scale)), h=Math.max(1,Math.round(img.height*scale));
   const c=document.createElement("canvas"); c.width=w; c.height=h;
   const ctx=c.getContext("2d");
   ctx.drawImage(img,0,0,w,h);
   const d=ctx.getImageData(0,0,w,h); const px=d.data;
   for(let i=0;i<px.length;i+=4){
    const g=0.299*px[i]+0.587*px[i+1]+0.114*px[i+2];
    if(mode==="contrast"){
     const v=Math.max(0,Math.min(255,(g-128)*1.75+128)); px[i]=px[i+1]=px[i+2]=v;
    }else if(mode==="threshold"){
     const v=g>160?255:g<105?0:128; px[i]=px[i+1]=px[i+2]=v;
    }else{px[i]=px[i+1]=px[i+2]=g;}
   }
   ctx.putImageData(d,0,0); resolve(c.toDataURL("image/jpeg",0.9));
  }; img.onerror=reject; img.src=image;
 });
}
let ocrWorkerPromise=null;
async function getOCRWorker(Tesseract){
 if(!ocrWorkerPromise){ocrWorkerPromise=Tesseract.createWorker("por+eng");}
 return await ocrWorkerPromise;
}

function cropOCRImage(image,region){
 return new Promise((resolve,reject)=>{
  const img=new Image(); img.onload=()=>{
   const c=document.createElement("canvas");
   const sx=Math.round(img.width*region.x), sy=Math.round(img.height*region.y);
   const sw=Math.max(1,Math.round(img.width*region.w)), sh=Math.max(1,Math.round(img.height*region.h));
   c.width=sw*2; c.height=sh*2;
   const ctx=c.getContext("2d"); ctx.imageSmoothingEnabled=true; ctx.drawImage(img,sx,sy,sw,sh,0,0,c.width,c.height);
   resolve(c.toDataURL("image/jpeg",0.92));
  }; img.onerror=reject; img.src=image;
 });
}
function extractHandwrittenUnitCandidate(text){
 const raw=String(text||"").toUpperCase();
 const explicit=raw.match(/(?:BL(?:OCO)?|BLOCK)\s*[:#.\- ]?\s*(\d{1,2})[\s\S]{0,24}?(?:AP(?:TO)?|APT|UNID(?:ADE)?)\s*[:#.\- ]?\s*(\d{3,4})/i);
 if(explicit)return {block:explicit[1],apt:explicit[2],pattern:"explicit-label"};
 const compact=raw.match(/(?:^|[^A-Z0-9])(\d{1,2})\s*[-/]\s*(\d{3,4})(?:[^A-Z0-9]|$)/);
 if(compact)return {block:compact[1],apt:compact[2],pattern:"block-apartment"};
 return null;
}
async function recognizeHandwrittenUnit(Tesseract,image){
 const worker=await getOCRWorker(Tesseract);
 const regions=[
  {name:"imagem-completa",x:0,y:0,w:1,h:1},
  {name:"quadrante-superior-esquerdo",x:0,y:0,w:.58,h:.58},
  {name:"quadrante-superior-direito",x:.42,y:0,w:.58,h:.58},
  {name:"quadrante-inferior-esquerdo",x:0,y:.42,w:.58,h:.58},
  {name:"quadrante-inferior-direito",x:.42,y:.42,w:.58,h:.58}
 ];
 const candidates=[];
 for(const region of regions){
  try{
   const cropped=await cropOCRImage(image,region);
   const prepared=await preprocessOCRImage(cropped,"threshold");
   await worker.setParameters({tessedit_pageseg_mode:"11",preserve_interword_spaces:"1"});
   const result=await worker.recognize(prepared);
   const text=String(result?.data?.text||"").trim();
   const unit=extractHandwrittenUnitCandidate(text);
   if(unit)candidates.push({...unit,region:region.name,ocrText:text,confidence:Number(result?.data?.confidence||0)/100});
  }catch{}
 }
 const unique=[];
 for(const c of candidates){
  if(!unique.some(x=>x.block===c.block&&x.apt===c.apt))unique.push(c);
 }
 return unique.slice(0,5);
}
async function recognizeBestOCR(Tesseract,image){
 const worker=await getOCRWorker(Tesseract);
 const variants=[];
 // Leitura rápida: duas passagens costumam ser suficientes para etiquetas logísticas.
 for(const [mode,psm] of [["original","11"],["contrast","6"]]){
  try{
   const src=mode==="original"?image:await preprocessOCRImage(image,mode);
   await worker.setParameters({tessedit_pageseg_mode:psm});
   const result=await worker.recognize(src);
   const text=String(result?.data?.text||"").trim();
   const confidence=Number(result?.data?.confidence||0)/100;
   const useful=(text.match(/[A-Za-zÀ-ÿ0-9]{3,}/g)||[]).length;
   variants.push({text,confidence,score:confidence+Math.min(.2,useful/250),mode:`ocr-local-${mode}-psm${psm}`});
  }catch{}
 }
 return variants.sort((a,b)=>b.score-a.score)[0]||{text:"",confidence:0,mode:"ocr-local"};
}
async function analyzeLabelWithAI(image){
 let remoteResult=null;
 if(AI_LABEL_ENDPOINT){
  const res=await fetch(AI_LABEL_ENDPOINT,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({image,includeHandwritingReview:true})});
  if(!res.ok)throw new Error("AI_LABEL_REQUEST_FAILED");
  remoteResult=await res.json();
 }
 const Tesseract=await loadTesseract();
 const best=remoteResult?null:await recognizeBestOCR(Tesseract,image);
 const text=String(remoteResult?.ocrText||best?.text||"");
 const unit=extractUnitFromText(text);
 const handwrittenCandidates=await recognizeHandwrittenUnit(Tesseract,image);
 const barcodeScan=await detectBarcodesFromImage(image);
 const ocrTracking=remoteResult?.tracking||extractTracking(text);
 const barcodeTracking=barcodeTrackingCandidate(barcodeScan.values);
 const trackingConflict=!!(ocrTracking&&barcodeTracking&&String(ocrTracking).toUpperCase()!==barcodeTracking);
 return {...(remoteResult||{}),tracking:ocrTracking||barcodeTracking,ocrTracking:ocrTracking||"",barcodeTracking:barcodeTracking||"",trackingConflict,barcodeValues:barcodeScan.values||[],barcodeSupported:barcodeScan.supported,barcodeMessage:barcodeScan.message,invoice:remoteResult?.invoice||extractInvoice(text),carrier:remoteResult?.carrier||detectCarrier(text),recipientName:remoteResult?.recipientName||"",block:remoteResult?.block||unit.block,apt:remoteResult?.apt||unit.apt,printedUnit:remoteResult?.printedUnit||{block:unit.block,apt:unit.apt},handwrittenUnitCandidates:[...(remoteResult?.handwrittenUnitCandidates||[]),...handwrittenCandidates].filter((c,i,a)=>a.findIndex(x=>String(x.block)===String(c.block)&&String(x.apt)===String(c.apt))===i),ocrText:text,confidence:remoteResult?.confidence??best?.confidence??0,mode:remoteResult?.mode||best?.mode||"remote-ai+local-handwriting-review"};
}
// WhatsApp gratuito: abre uma conversa com texto preenchido; o usuário confirma o envio.
function phoneForWhatsApp(phone){
 let n=String(phone||"").replace(/\D/g,"");
 if(n.startsWith("00")) n=n.slice(2);
 if(n.length===10||n.length===11) n="55"+n;
 return n;
}
function displayUnit(block,apt){
 const b=String(block||"").trim(); const a=String(apt||"").trim();
 if(b&&a)return `${b.replace(/^bloco\s*/i,"")}-${a}`;
 if(a)return a;
 if(b)return b;
 return "Não informado";
}

function whatsappUrl(phone,message){
 const n=phoneForWhatsApp(phone);
 if(!n||n.length<12) return null;
 return "https://wa.me/"+n+"?text="+encodeURIComponent(message);
}
function openWhatsAppChat(phone,message){
 const url=whatsappUrl(phone,message);
 if(!url) return false;
 // Abre em outra aba/janela para manter o The Door aberto no celular e computador.
 const win=window.open(url,"_blank");
 if(!win) return false;
 return true;
}
async function provisionInvitedUser(firebaseUser){
 const email=normalizeEmail(firebaseUser?.email);
 if(!email)return false;
 const profileRef=doc(db,"usuarios",firebaseUser.uid);
 const profileSnap=await getDoc(profileRef);
 if(profileSnap.exists())return true;
 const inviteSnap=await getDoc(doc(db,"convites",email));
 if(!inviteSnap.exists())return false;
 const invite=inviteSnap.data();
 if(invite.status!=="pending"||normalizeEmail(invite.email)!==email||!invite.condominioId)return false;
 await setDoc(profileRef,{nome:invite.nome||firebaseUser.displayName||"",email,role:invite.role||"admin",status:"active",condominioId:String(invite.condominioId),createdAt:serverTimestamp()});
 try{await updateDoc(doc(db,"convites",email),{status:"accepted",acceptedAt:serverTimestamp()});}catch{}
 return true;
}

function AppContent({user,onLogout}){
 const [data,setData]=useState(initial); const [tab,setTab]=useState("home"); const [query,setQuery]=useState(""); const [supportOpen,setSupportOpen]=useState(false);
 const [showAdd,setShowAdd]=useState(false); const [showResidentImport,setShowResidentImport]=useState(false); const [residentImportPreview,setResidentImportPreview]=useState(null); const [showCorrespondence,setShowCorrespondence]=useState(false); const [sharingCorrespondence,setSharingCorrespondence]=useState(null); const [identifyingCorrespondence,setIdentifyingCorrespondence]=useState(null); const [menuOpen,setMenuOpen]=useState(false); const [showResident,setShowResident]=useState(false); const [residentEdit,setResidentEdit]=useState(null); const [residentUnit,setResidentUnit]=useState(null); const [showCourier,setShowCourier]=useState(false); const [scan,setScan]=useState(false); const [qrOrder,setQrOrder]=useState(null); const [pickupReceiptOrders,setPickupReceiptOrders]=useState([]);
 const [notice,setNotice]=useState(""); const [detailOrder,setDetailOrder]=useState(null); const [editingNotification,setEditingNotification]=useState(null); const [editingCorrespondenceNotification,setEditingCorrespondenceNotification]=useState(null); const [selectedOrderIds,setSelectedOrderIds]=useState([]); const [identifyingOrder,setIdentifyingOrder]=useState(null);
 const [tenantId,setTenantId]=useState(""); const [tenantName,setTenantName]=useState(""); const [cloudReady,setCloudReady]=useState(false); const [cloudError,setCloudError]=useState("");
 const lastCloudJson=useRef(""); const applyingCloud=useRef(false);
 // O perfil do usuário é provisionado pelo administrador no Firestore; o cliente não pode definir seu próprio condomínio.
 useEffect(()=>{
  let stopData=null; let active=true;
  async function connect(){
   try{
    const profileSnap=await getDoc(doc(db,"usuarios",user.uid));
    if(!active)return;
    if(!profileSnap.exists()) {setCloudError("Seu usuário ainda não foi vinculado a um condomínio. Peça ao administrador do The Door para concluir seu cadastro.");return;}
    const profile=profileSnap.data();
    if(profile.status!=="active"||!profile.condominioId){setCloudError("Seu acesso está inativo ou ainda não foi vinculado a um condomínio. Entre em contato com o administrador.");return;}
    const cid=String(profile.condominioId); setTenantId(cid);
    const condoSnap=await getDoc(doc(db,"condominios",cid));
    if(!active)return;
    if(condoSnap.exists()){
     const condo=condoSnap.data(), license=condo.licenca||{};
     setTenantName(String(condo.nome||"Condomínio"));
     const today=new Date().toISOString().slice(0,10);
     if(["suspenso","inativo"].includes(String(condo.status||"").toLowerCase()) || ["suspensa","suspenso","expirada","cancelada"].includes(String(license.status||"").toLowerCase()) || (license.vencimento&&license.vencimento<today)){
      setCloudError("A licença deste condomínio está suspensa ou vencida. Entre em contato com o administrador do The Door para regularizar o acesso.");return;
     }
    }
    const dataRef=doc(db,"condominios",cid,"dados","app");
    stopData=onSnapshot(dataRef,async snap=>{
     if(!active)return;
     if(!snap.exists()){
      try{await setDoc(dataRef,{residents:[],couriers:[],orders:[],correspondences:[],updatedAt:serverTimestamp()},{merge:false});}catch(e){if(active)setCloudError("Não foi possível inicializar os dados do condomínio. Confira as regras do Firestore.");}
      return;
     }
     const cloud=snap.data(); const clean={residents:Array.isArray(cloud.residents)?cloud.residents:[],couriers:Array.isArray(cloud.couriers)?cloud.couriers:[],orders:Array.isArray(cloud.orders)?cloud.orders:[],correspondences:Array.isArray(cloud.correspondences)?cloud.correspondences:[]};
     let hydrated=clean;
     try{hydrated=await hydrateFirestorePhotos(clean,cid);}catch(photoError){console.warn("Não foi possível carregar algumas fotos armazenadas no Firestore.",photoError);}
     lastCloudJson.current=JSON.stringify(stripPhotos(clean));
     applyingCloud.current=true;
     setData(current=>mergeLocalPhotos(hydrated,current));
     setCloudError(""); setCloudReady(true);
     Promise.resolve().then(()=>{applyingCloud.current=false;});
    },e=>{if(active)setCloudError("Falha ao sincronizar com o Firestore. Confira as regras e o vínculo do usuário.");});
   }catch(e){if(active)setCloudError(e.code==="permission-denied"?"Acesso negado pelo Firestore. Confira o cadastro do usuário e as regras de segurança.":"Não foi possível conectar ao Firestore. Verifique a conexão e as configurações do Firebase.");}
  }
  connect(); return ()=>{active=false;if(stopData)stopData();};
 },[user.uid]);
 useEffect(()=>{
  if(!cloudReady||!tenantId||applyingCloud.current)return;
  const cloudData=stripPhotos(data); const json=JSON.stringify(cloudData);
  if(json===lastCloudJson.current)return;
  const timer=setTimeout(async()=>{
   try{await setDoc(doc(db,"condominios",tenantId,"dados","app"),{...cloudData,updatedAt:serverTimestamp()});lastCloudJson.current=json;setCloudError("");}
   catch(e){setCloudError("Não foi possível salvar na nuvem. Verifique a conexão e as regras do Firestore.");}
  },500);
  return ()=>clearTimeout(timer);
 },[data,cloudReady,tenantId]);

 const orders=data.orders;
 const pending=orders.filter(o=>o.status==="Pendente");
 const notificationQueue=orders.filter(o=>o.status==="Pendente"&&o.notificationStatus!=="sent");
 const correspondenceNotificationQueue=data.correspondences.filter(c=>c.status!=="Entregue"&&c.status!=="Pendente"&&c.residentId&&c.notificationStatus!=="sent");
 const totalNotificationQueue=notificationQueue.length+correspondenceNotificationQueue.length;
 const residentsByBlock=useMemo(()=>{
  const groups={};
  for(const resident of data.residents||[]){
   const raw=String(resident.block||"").trim();
   const match=raw.match(/\d+/);
   const key=match?String(Number(match[0])):(raw||"Não informado");
   if(!groups[key])groups[key]={key,label:match?`Bloco ${Number(match[0])}`:(raw||"Bloco não informado"),count:0};
   groups[key].count++;
  }
  return Object.values(groups).sort((a,b)=>{
   const an=Number(a.key),bn=Number(b.key);
   if(Number.isFinite(an)&&Number.isFinite(bn))return an-bn;
   if(Number.isFinite(an))return -1;
   if(Number.isFinite(bn))return 1;
   return a.label.localeCompare(b.label,"pt-BR");
  });
 },[data.residents]);
 const filtered=useMemo(()=>orders.filter(o=>matchesSearch({...o,address:displayUnit(o.block,o.apt)},query)),[orders,query]);
 function notify(x){setNotice(x);setTimeout(()=>setNotice(""),2500)}
 function notificationMessage(order, kind="arrival"){
  const r=data.residents.find(x=>x.id===order.residentId);
  if(!r)return null;
  if(kind==="pickup")return `Olá, ${r.name}! Confirmamos que sua encomenda ${order.code} foi retirada na portaria. Obrigado!`;
  const template=order.customMessage||(order.status==="Encaminhada à portaria"?"Olá, {morador}! Sua encomenda {codigo} foi recebida na administração e foi encaminhada à portaria para retirada. Informe o código {rastreio} ao atendente. Obrigado!":"Olá, {morador}! Sua encomenda {codigo} está disponível para retirada na portaria. Informe o código {rastreio} ao atendente. Obrigado!");
  return String(template).replaceAll("{morador}",r.name||"morador").replaceAll("{codigo}",order.code||"").replaceAll("{rastreio}",order.tracking||order.code||"");
 }
 function saveEditedNotification(id,message){
  setData(d=>({...d,orders:d.orders.map(o=>o.id===id?{...o,customMessage:message.trim()}:o)}));
  setEditingNotification(null);notify("Mensagem atualizada. Ela estará pronta ao abrir o WhatsApp.");
 }
 function correspondenceNotificationMessage(item){
  const r=data.residents.find(x=>x.id===item.residentId); if(!r)return null;
  const template=item.customMessage||"Olá, {morador}! Sua {tipo} foi recebida na portaria e está disponível para retirada.{remetente}{rastreio} Por favor, compareça à portaria para retirar. Obrigado!";
  return String(template).replaceAll("{morador}",r.name||"morador").replaceAll("{tipo}",(item.type||"correspondência").toLowerCase()).replaceAll("{remetente}",item.sender?` Remetente: ${item.sender}.`:"").replaceAll("{rastreio}",item.tracking?` Código de rastreio: ${item.tracking}.`:"");
 }
 function saveEditedCorrespondenceNotification(id,message){
  setData(d=>({...d,correspondences:d.correspondences.map(c=>c.id===id?{...c,customMessage:message.trim()}:c)}));
  setEditingCorrespondenceNotification(null);notify("Mensagem da correspondência atualizada.");
 }
 function openCorrespondenceNotification(item){
  const r=data.residents.find(x=>x.id===item.residentId); if(!r){notify("Não há morador vinculado a esta correspondência.");return;}
  if(!phoneForWhatsApp(r.phone)||phoneForWhatsApp(r.phone).length<12){notify("Confira o telefone do morador com DDD e código do país.");return}
  const msg=correspondenceNotificationMessage(item);
  if(openWhatsAppChat(r.phone,msg))notify("Conversa aberta. Envie a mensagem e depois marque como enviada."); else notify("Não foi possível abrir a conversa. Permita pop-ups e tente novamente.");
 }
 function markCorrespondenceNotificationSent(id){
  setData(d=>({...d,correspondences:d.correspondences.map(c=>c.id===id?{...c,notificationStatus:"sent",notifiedAt:new Date().toISOString()}:c)}));
  notify("Aviso da correspondência marcado como enviado.");
 }
 async function analyzePendingOrder(order){
  if(!order?.photo)return;
  setData(d=>({...d,orders:d.orders.map(x=>x.id===order.id?{...x,identificationStatus:"reading"}:x)}));
  try{
   const result=await analyzeLabelWithAI(order.photo);
   const rawText=String(result?.ocrText||"");
   const unit=extractUnitFromText(rawText);
   const printedName=result?.recipientName||extractPrintedRecipient(rawText)||"";
   const block=String(result?.block||unit.block||"").trim();
   const apt=String(result?.apt||unit.apt||"").trim();
   const unitResidents=residentsAtUnit(data.residents,block,apt);
   const nameRanked=data.residents.map(r=>({resident:r,score:nameMatchesResident(printedName,r)})).sort((a,b)=>b.score-a.score);
   const unitResident=unitResidents.length===1?unitResidents[0]:null;
   const nameResident=nameRanked[0]?.score>=0.72?nameRanked[0].resident:null;
   const selectedResident=unitResident||(nameResident&&(!block&&!apt)?nameResident:null);
   const nameConflict=!!(unitResident&&printedName&&nameMatchesResident(printedName,unitResident)<0.72);
   const enriched={...(result||{}),block,apt,recipientName:printedName,unitResidentIds:unitResidents.map(r=>r.id),unitResidentNames:unitResidents.map(r=>r.name),unitResidentId:unitResident?.id||"",unitResidentName:unitResident?.name||"",nameMatchedResidentId:nameResident?.id||"",nameMatchedResidentName:nameResident?.name||"",nameMatchScore:nameRanked[0]?.score||0,nameConflict,reviewRequired:!block||!apt||unitResidents.length!==1||nameConflict,invoice:result?.invoice||extractInvoice(rawText)||""};
   setData(d=>({...d,orders:d.orders.map(x=>x.id===order.id?{...x,aiLabel:enriched,identificationStatus:"ready",tracking:enriched.tracking||x.tracking||"",invoice:enriched.invoice||x.invoice||"",courier:enriched.carrier||x.courier||"",residentId:selectedResident?.id||"",residentName:selectedResident?.name||"",address:selectedResident?`${selectedResident.block||""} / ${selectedResident.apt||""}`:x.address||""}:x)}));
  }catch(e){
   setData(d=>({...d,orders:d.orders.map(x=>x.id===order.id?{...x,identificationStatus:"error"}:x)}));
  }
 }
 async function analyzePendingCorrespondence(item){
  if(!item?.photo)return;
  setData(d=>({...d,correspondences:d.correspondences.map(x=>x.id===item.id?{...x,identificationStatus:"reading"}:x)}));
  try{
   const result=await analyzeLabelWithAI(item.photo);
   const rawText=String(result?.ocrText||"");
   const unit=extractUnitFromText(rawText);
   const match=findResidentFromLabel(data.residents,rawText);
   const matched=match?.resident||null;
   const resolvedBlock=result?.block||unit.block||matched?.block||"";
   const resolvedApt=result?.apt||unit.apt||matched?.apt||"";
   const enriched={...(result||{}),block:resolvedBlock,apt:resolvedApt,recipientName:result?.recipientName||matched?.name||"",matchedResidentId:matched?.id||"",matchScore:match?.score||0,matchedResidentName:matched?.name||"",sender:result?.sender||extractSender(rawText)||"",type:result?.type||extractCorrespondenceType(rawText)};
   setData(d=>({...d,correspondences:d.correspondences.map(x=>x.id===item.id?{...x,aiLabel:enriched,identificationStatus:"ready",tracking:enriched.tracking||x.tracking||"",carrier:enriched.carrier||x.carrier||"",sender:enriched.sender||x.sender||"",type:enriched.type||x.type||"Carta",residentId:matched?.id||x.residentId||"",residentName:matched?.name||x.residentName||"",address:matched?`${matched.block||""} / ${matched.apt||""}`:x.address||""}:x)}));
  }catch(e){
   setData(d=>({...d,correspondences:d.correspondences.map(x=>x.id===item.id?{...x,identificationStatus:"error"}:x)}));
  }
 }
 function confirmCorrespondenceIdentification(item,residentId){
  const resident=data.residents.find(r=>r.id===residentId);
  if(!resident){notify("Selecione um morador antes de confirmar.");return;}
  const ai=item.aiLabel||{};
  const updated={...item,residentId,residentName:resident.name,address:`${resident.block||""} / ${resident.apt||""}`,tracking:ai.tracking||item.tracking||"",carrier:ai.carrier||item.carrier||"",sender:ai.sender||item.sender||"",type:ai.type||item.type||"Carta",status:"Aguardando",identificationStatus:"identified",notificationStatus:item.notificationStatus||"pending",identifiedAt:new Date().toISOString()};
  setData(d=>({...d,correspondences:d.correspondences.map(x=>x.id===item.id?updated:x)}));
  setIdentifyingCorrespondence(null);
  notify("Correspondência identificada. Agora você pode avisar o morador.");
 }
 function confirmIdentification(order,residentId,manualFields={}){
  const resident=data.residents.find(r=>r.id===residentId);
  if(!resident){notify("Selecione um morador antes de confirmar.");return;}
  const ai=order.aiLabel||{};
  const reviewedBlock=String(manualFields.block||ai.block||resident.block||"").trim();
  const reviewedApt=String(manualFields.apt||ai.apt||resident.apt||"").trim();
  if((reviewedBlock&&normalizeOCRText(reviewedBlock)!==normalizeOCRText(resident.block))||(reviewedApt&&normalizeOCRText(reviewedApt)!==normalizeOCRText(resident.apt))){notify("A unidade conferida não corresponde ao morador selecionado. Revise bloco e apartamento.");return;}
  const mismatch=!!(manualFields.printedRecipient&&nameMatchesResident(manualFields.printedRecipient,resident)<.72);
  if(mismatch&&!manualFields.nameConfirmed){notify("É necessário confirmar com o morador se ele aguarda a encomenda em nome de outra pessoa.");return;}
  const updated={...order,residentId,residentName:resident.name,address:`${resident.block||""} / ${resident.apt||""}`,tracking:manualFields.tracking||ai.tracking||order.tracking||"",invoice:manualFields.invoice||ai.invoice||order.invoice||"",courier:ai.carrier||order.courier||"",identificationStatus:"identified",identifiedAt:new Date().toISOString(),visionReview:{printedRecipient:manualFields.printedRecipient||"",reviewedBlock,reviewedApt,handwrittenCandidate:manualFields.handwrittenChoice||"",nameMismatchConfirmed:mismatch&&!!manualFields.nameConfirmed,reviewedAt:new Date().toISOString()}};
  setData(d=>({...d,residents:manualFields.saveAlias&&mismatch?d.residents.map(r=>r.id===residentId?{...r,recipientAliases:Array.from(new Set([...residentAliases(r),manualFields.printedRecipient.trim()]))}:r):d.residents,orders:d.orders.map(x=>x.id===order.id?updated:x)}));
  setIdentifyingOrder(null);
  setTab("orders");
  notify("Identificação confirmada pelo operador. O aviso ao morador continua dependendo de ação manual.");
 }
 async function importResidentsFile(file){
 try{
  const result=file.name.toLowerCase().endsWith(".pdf")?await extractResidentsFromPdf(file):parseResidentsCsv(await file.text());
  const residents=dedupeResidents(result.residents||[]);
  if(!residents.length){notify("Nenhum morador válido foi encontrado no arquivo.");return;}
  const blocks={}; residents.forEach(r=>{const key=String(r.block||"Não informado").trim()||"Não informado";blocks[key]=(blocks[key]||0)+1;});
  setResidentImportPreview({fileName:file.name,residents,warnings:result.warnings||[],sourceLines:result.sourceLines||0,blocks,withPhone:residents.filter(r=>r.phone).length,withoutPhone:residents.filter(r=>!r.phone).length,duplicatesRemoved:(result.residents||[]).length-residents.length});
 }catch(e){console.error(e);notify("Não foi possível ler o arquivo. Use o PDF original ou um CSV com Nome, Bloco, Apartamento e Contato.");}
}
function confirmResidentImport(){
 const preview=residentImportPreview;if(!preview?.residents?.length)return;
 const incoming=mergeResidentRecords(preview.residents);
 setData(d=>{const byKey=new Map();const merged=[];
  for(const old of d.residents||[]){const key=residentImportKey(old);if(!key.replace(/\|/g,""))continue;if(!byKey.has(key)){byKey.set(key,merged.length);merged.push({...old});}else{const idx=byKey.get(key),base=merged[idx];merged[idx]={...base,...old,phone:old.phone||base.phone||"",phoneAlt:old.phoneAlt||base.phoneAlt||"",email:old.email||base.email||"",cpf:old.cpf||base.cpf||"",carModel:old.carModel||base.carModel||"",carColor:old.carColor||base.carColor||"",plate:old.plate||base.plate||"",street:old.street||base.street||"",quadra:old.quadra||base.quadra||""};}}
  let updated=0,added=0;
  for(const r of incoming){const key=residentImportKey(r);if(byKey.has(key)){const idx=byKey.get(key),old=merged[idx];const next={...old,...Object.fromEntries(Object.entries(r).filter(([k,v])=>v!==""&&v!==null&&v!==undefined)),id:old.id,phone:r.phone||old.phone||"",phoneAlt:r.phoneAlt||old.phoneAlt||"",email:r.email||old.email||"",cpf:r.cpf||old.cpf||"",carModel:r.carModel||old.carModel||"",carColor:r.carColor||old.carColor||"",plate:r.plate||old.plate||"",street:r.street||old.street||"",quadra:r.quadra||old.quadra||""};if(JSON.stringify(next)!==JSON.stringify(old))updated++;merged[idx]=next;}else{const item={...r,id:uid("mor")};byKey.set(key,merged.length);merged.push(item);added++;}}
  return {...d,residents:merged};});
 setResidentImportPreview(null);setShowResidentImport(false);notify(`Importação concluída: ${incoming.length} registros analisados. Telefones encontrados: ${preview.withPhone||0}; sem telefone no arquivo: ${preview.withoutPhone||0}. Dados existentes preservados quando o PDF estava vazio.`);
}
 async function addOrder(o){
  const {notificationChoice="later",...orderFields}=o;
  const newId=uid("enc");
  const photo=await persistPhoto(orderFields.photo,tenantId,"encomendas",newId);
  const newOrder={...orderFields,photo,id:newId,code:"TD-"+Math.random().toString(36).slice(2,8).toUpperCase(),status:"Pendente",receivedAt:new Date().toISOString(),notificationStatus:"pending",identificationStatus:o.identificationStatus||"pending"};
  setData(d=>({...d,orders:[newOrder,...d.orders]}));
  setShowAdd(false);
  setTab("pending");
  notify("Encomenda recebida e enviada para Pendências.");
 }
 function openQueuedNotification(order){
  const r=data.residents.find(x=>x.id===order.residentId);
  if(!r){notify("Não há morador vinculado a esta encomenda.");return}
  const msg=notificationMessage(order);
  if(!phoneForWhatsApp(r.phone)||phoneForWhatsApp(r.phone).length<12){notify("Confira o telefone do morador com DDD e código do país.");return}
  if(openWhatsAppChat(r.phone,msg))notify("Conversa aberta. Envie a mensagem no WhatsApp e depois volte para marcar como enviada.");
  else notify("Não foi possível abrir a conversa. Permita pop-ups e tente novamente.");
 }
 function markNotificationSent(id){
  setData(d=>({...d,orders:d.orders.map(o=>o.id===id?{...o,notificationStatus:"sent",notifiedAt:new Date().toISOString()}:o)}));
  notify("Aviso marcado como enviado.");
 }
 function toggleOrderSelection(id){setSelectedOrderIds(ids=>ids.includes(id)?ids.filter(x=>x!==id):[...ids,id])}
 function selectAllPending(){setSelectedOrderIds(pending.map(o=>o.id))}
 function clearOrderSelection(){setSelectedOrderIds([])}
 function bulkDeliver(ids=selectedOrderIds){
  const unique=[...new Set(ids)].filter(id=>orders.some(o=>o.id===id&&o.status==="Pendente"));
  if(!unique.length){notify("Selecione pelo menos uma encomenda pendente.");return}
  if(!confirm(`Confirmar a retirada de ${unique.length} encomenda(s) selecionada(s)?`))return;
  const now=new Date().toISOString();
  const pickedOrders=unique.map(id=>orders.find(o=>o.id===id)).filter(Boolean).map(o=>({...o,status:"Retirada",pickedAt:now,pickupMethod:"manual",notificationStatus:o.notificationStatus}));
  setData(d=>({...d,orders:d.orders.map(o=>unique.includes(o.id)?{...o,status:"Retirada",pickedAt:now,pickupMethod:"manual",notificationStatus:o.notificationStatus}:o)}));
  setSelectedOrderIds([]);
  setPickupReceiptOrders(pickedOrders);
  notify(`${unique.length} encomenda(s) marcada(s) como retirada.`);
 }
 function forwardToPortaria(id){
  const o=orders.find(x=>x.id===id);
  if(!o||o.status!=="Pendente"||o.identificationStatus!=="identified"||!o.residentId){notify("Identifique o morador da encomenda antes de encaminhá-la à portaria.");return;}
  const r=data.residents.find(x=>x.id===o.residentId);
  if(!r){notify("Morador não encontrado. Confirme a identificação da encomenda.");return;}
  const now=new Date();
  const date=now.toLocaleDateString("pt-BR");
  const message=`Olá, ${r.name||"morador"}! Sua encomenda ${o.code||""} foi encaminhada à portaria para retirada no dia ${date}. Por favor, compareça à portaria para retirar. Obrigado!`;
  const updated={...o,status:"Encaminhada à portaria",forwardedAt:now.toISOString(),notificationStatus:"opened",customMessage:message};
  setData(d=>({...d,orders:d.orders.map(x=>x.id===id?updated:x)}));
  if(phoneForWhatsApp(r.phone)&&phoneForWhatsApp(r.phone).length>=12){
   if(openWhatsAppChat(r.phone,message)) notify("Encomenda encaminhada à portaria. WhatsApp aberto com a mensagem pronta para o morador.");
   else notify("Encomenda encaminhada à portaria. Não foi possível abrir o WhatsApp automaticamente.");
  }else{
   notify("Encomenda encaminhada à portaria, mas o morador não possui WhatsApp cadastrado.");
  }
 }
 function bulkForwardToPortaria(ids=selectedOrderIds){
  const unique=[...new Set(ids)].filter(id=>orders.some(o=>o.id===id&&o.status==="Pendente"&&o.identificationStatus==="identified"&&o.residentId));
  if(!unique.length){notify("Selecione encomendas identificadas para encaminhar à portaria.");return}
  if(!confirm(`Encaminhar ${unique.length} encomenda(s) para a portaria?`))return;
  const now=new Date();
  const date=now.toLocaleDateString("pt-BR");
  setData(d=>({...d,orders:d.orders.map(o=>unique.includes(o.id)?{...o,status:"Encaminhada à portaria",forwardedAt:now.toISOString(),notificationStatus:"opened",customMessage:`Olá, ${data.residents.find(r=>r.id===o.residentId)?.name||"morador"}! Sua encomenda ${o.code||""} foi encaminhada à portaria para retirada no dia ${date}. Por favor, compareça à portaria para retirar. Obrigado!`}:o)}));
  setSelectedOrderIds([]);
  notify(`${unique.length} encomenda(s) encaminhada(s) à portaria. Para envio da mensagem, abra cada encomenda e use o WhatsApp.`);
 }
 function notificationGroups(){
  const groups=new Map();
  notificationQueue.forEach(o=>{const key=o.residentId||o.residentName||o.id;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(o);});
  return [...groups.values()].sort((a,b)=>{const ra=data.residents.find(r=>r.id===a[0].residentId),rb=data.residents.find(r=>r.id===b[0].residentId);return String(ra?.name||a[0].residentName||"").localeCompare(String(rb?.name||b[0].residentName||""),"pt-BR")});
 }
 function groupedNotificationMessage(list){
  const first=list[0]; const r=data.residents.find(x=>x.id===first?.residentId); if(!r)return null;
  const lines=list.map(o=>`• ${o.code}${o.tracking?` — rastreio ${o.tracking}`:""}`);
  return `Olá, ${r.name}! Você possui ${list.length} encomenda${list.length===1?"":"s"} disponível${list.length===1?"":"eis"} para retirada na portaria:\n\n${lines.join("\n")}\n\nTodas estão disponíveis para retirada. Obrigado!`;
 }
 function openGroupedNotification(list){
  const r=data.residents.find(x=>x.id===list[0]?.residentId);
  if(!r){notify("Não há morador vinculado a estas encomendas.");return}
  if(!phoneForWhatsApp(r.phone)||phoneForWhatsApp(r.phone).length<12){notify("Confira o telefone do morador com DDD e código do país.");return}
  const msg=groupedNotificationMessage(list);
  if(openWhatsAppChat(r.phone,msg))notify(`Conversa de ${r.name} aberta com ${list.length} encomenda(s). Depois de enviar, marque o grupo como enviado.`);
  else notify("Não foi possível abrir a conversa. Permita pop-ups e tente novamente.");
 }
 function markNotificationGroupSent(list){
  const ids=list.map(o=>o.id);
  setData(d=>({...d,orders:d.orders.map(o=>ids.includes(o.id)?{...o,notificationStatus:"sent",notifiedAt:new Date().toISOString()}:o)}));
  notify(`${list.length} aviso(s) marcado(s) como enviado(s).`);
 }
 function removeOrder(id){if(confirm("Excluir esta encomenda?"))setData(d=>({...d,orders:d.orders.filter(o=>o.id!==id)}))}
 function removeResident(id){
  const resident=data.residents.find(r=>r.id===id);
  if(!resident)return;
  const pendingOrders=data.orders.filter(o=>o.residentId===id&&o.status==="Pendente").length;
  const pendingCorrespondences=data.correspondences.filter(c=>c.residentId===id&&c.status!=="Entregue").length;
  if(pendingOrders||pendingCorrespondences){
   const parts=[];
   if(pendingOrders)parts.push(`${pendingOrders} encomenda(s) pendente(s)`);
   if(pendingCorrespondences)parts.push(`${pendingCorrespondences} correspondência(s) pendente(s)`);
   notify(`Não é possível excluir ${resident.name}. Há ${parts.join(" e ")} vinculada(s) a este morador.`);
   return;
  }
  if(!confirm(`Excluir o cadastro de ${resident.name}? O histórico de encomendas e correspondências será mantido.`))return;
  setData(d=>({...d,residents:d.residents.filter(r=>r.id!==id)}));
  notify("Morador excluído. O histórico foi preservado.");
}
 function deliver(id){
  const o=orders.find(x=>x.id===id);
  if(!o)return;
  const picked={...o,status:"Retirada",pickedAt:new Date().toISOString(),pickupMethod:"manual"};
  setData(d=>({...d,orders:d.orders.map(x=>x.id===id?picked:x)}));
  setPickupReceiptOrders([picked]);
  notify("Retirada registrada. Comprovante pronto para compartilhar com o morador.");
 }
 function scannedCheckout(value){
  const clean=value.trim();
  const o=orders.find(x=>x.status==="Pendente"&&(String(x.code).toLowerCase()===clean.toLowerCase()||String(x.tracking||"").toLowerCase()===clean.toLowerCase()));
  if(!o){notify("Código não encontrado entre as encomendas pendentes.");return}
  const method=String(o.code).toLowerCase()===clean.toLowerCase()?"QR Code":"código de barras";
  const picked={...o,status:"Retirada",pickedAt:new Date().toISOString(),pickupMethod:method};
  setData(d=>({...d,orders:d.orders.map(x=>x.id===o.id?picked:x)}));
  setScan(false);setQrOrder(null);
  setPickupReceiptOrders([picked]);
  notify("Retirada registrada. Comprovante pronto para compartilhar com o morador.");
 }
 function openWhatsApp(phone,msg){if(!whatsappUrl(phone,msg)){notify("Confira o telefone do morador com DDD e código do país antes de enviar pelo WhatsApp.");return}if(!openWhatsAppChat(phone,msg))notify("O navegador bloqueou a nova janela. Permita pop-ups para o The Door e tente novamente.")}
  async function sendWhatsApp(o){
  const r=data.residents.find(x=>x.id===o.residentId);
  if(!r){notify("Cadastre ou vincule um morador para enviar a mensagem.");return}
  const msg=notificationMessage(o);
  if(!msg){notify("Não foi possível montar a mensagem para este morador.");return}
  openWhatsApp(r.phone,msg);
 }
  function sendPickupConfirmation(o,method){setPickupReceiptOrders([{...o,pickupMethod:method||o.pickupMethod||"manual"}]);}
 async function addCorrespondence(c){const id=uid("cor");const photo=await persistPhoto(c.photo,tenantId,"correspondencias",id);const item={...c,photo,id,status:"Pendente",receivedAt:new Date().toISOString(),residentId:"",residentName:"",address:"",identificationStatus:"pending"};setData(d=>({...d,correspondences:[item,...d.correspondences]}));setShowCorrespondence(false);setTab("correspondence");notify("Correspondência salva com foto na nuvem e enviada para Pendências.")}
 function deliverCorrespondence(id){setData(d=>({...d,correspondences:d.correspondences.map(c=>c.id===id?{...c,status:"Entregue",deliveredAt:new Date().toISOString()}:c)}));notify("Correspondência marcada como entregue.")}
 function removeCorrespondence(id){if(confirm("Excluir esta correspondência?"))setData(d=>({...d,correspondences:d.correspondences.filter(c=>c.id!==id)}))}
 if(cloudError&&!cloudReady)return <div className="auth-screen"><div className="auth-card"><img src={brandIcon} alt="Logo The Door"/><h1>The Door</h1><p>{cloudError}</p><button className="primary wide" onClick={()=>signOut(auth)}>Sair</button></div></div>;
 if(!cloudReady)return <div className="auth-screen"><div className="auth-card"><img src={brandIcon} alt="Logo The Door"/><h1>The Door</h1><p>Conectando ao condomínio e sincronizando os dados...</p></div></div>;
 return <div className="app">
  <header><div className="brand"><img className="brand-logo" src={brandIcon} alt="Logo The Door"/><div><b>THE DOOR</b><small className="condo-name">{tenantName||"Condomínio"}</small><small>Gestão de encomendas e correspondências</small></div></div><div className="header-actions"><span className="user-email">{user.email||user.displayName||"Usuário"}</span><button className="icon-menu-btn" onClick={()=>setMenuOpen(true)} title="Menu"><Menu/></button><button onClick={onLogout}><LogOut/> Sair</button></div></header>
  <main>
   {tab==="pending"&&<PendingIdentification data={data} onOpen={setIdentifyingOrder} onAnalyze={analyzePendingOrder}/>}
   {tab==="home"&&<Dashboard pending={pending} orders={orders} onAdd={()=>setShowAdd(true)} onScan={()=>setScan(true)} onWhats={sendWhatsApp} onDeliver={deliver} onForwardToPortaria={forwardToPortaria} onDelete={removeOrder} onShowQr={setQrOrder}/>}
   {tab==="orders"&&<><SectionTitle icon={<History/>} title="Encomendas"/><div className="toolbar"><div className="search"><Search/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Buscar código, rastreio, nota fiscal, morador ou apartamento..."/></div><button className="primary" onClick={()=>setShowAdd(true)}><Plus/> Nova encomenda</button></div><div className="bulk-bar"><div><b>{selectedOrderIds.length} selecionada(s)</b><small>Use a seleção para dar baixa em várias encomendas de uma vez.</small></div><div className="bulk-actions"><button onClick={selectAllPending}>Selecionar pendentes</button><button onClick={clearOrderSelection} disabled={!selectedOrderIds.length}>Limpar</button><button onClick={()=>bulkForwardToPortaria()} disabled={!selectedOrderIds.length}>Encaminhar à portaria</button><button className="primary" onClick={()=>bulkDeliver()} disabled={!selectedOrderIds.length}><CheckCircle2/> Dar baixa em lote</button></div></div><OrderList orders={filtered} data={data} onWhats={sendWhatsApp} onDeliver={deliver} onForwardToPortaria={forwardToPortaria} onDelete={removeOrder} onShowQr={setQrOrder} onShowDetails={setDetailOrder} onConfirmPickup={sendPickupConfirmation} selectable selectedIds={selectedOrderIds} onToggleSelect={toggleOrderSelection}/></>}
   {tab==="correspondence"&&<><SectionTitle icon={<Mail/>} title="Cartas e correspondências"/><div className="toolbar"><div className="search"><Search/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Buscar morador, remetente, código ou tipo..."/></div><button className="primary" onClick={()=>setShowCorrespondence(true)}><Plus/> Nova correspondência</button></div><PendingCorrespondence data={data} onOpen={setIdentifyingCorrespondence} onAnalyze={analyzePendingCorrespondence}/><div className="section-title" style={{marginTop:20}}><History/><h2>Histórico</h2></div>{data.correspondences.filter(c=>c.status!=="Pendente"&&matchesSearch({...c,address:displayUnit(c.block,c.apt)},query)).length===0?<div className="empty">Nenhuma correspondência identificada ainda.</div>:<div className="cards">{data.correspondences.filter(c=>c.status!=="Pendente"&&matchesSearch({...c,address:displayUnit(c.block,c.apt)},query)).map(c=>{const r=data.residents.find(x=>x.id===c.residentId);return <div className="card order" key={c.id}>{c.photo&&<img className="order-photo" src={c.photo} alt="Correspondência" style={{width:88,height:88,objectFit:"cover",borderRadius:10,flexShrink:0}}/>}<div className="order-main"><div className="code">{c.type||"Correspondência"}</div><b>{r?.name||c.residentName||"Morador não vinculado"}</b><small>{r?displayUnit(r.block,r.apt):c.address||"Bloco/apartamento não informado"}</small><small>Remetente: {c.sender||"Não informado"}</small>{c.tracking&&<small>Código: {c.tracking}</small>}{c.carrier&&<small>Transportadora: {c.carrier}</small>}<small>Recebida: {new Date(c.receivedAt).toLocaleString("pt-BR")}</small><span className={c.status==="Entregue"?"badge done":"badge"}>{c.status}</span></div><div className="order-actions"><button title="Enviar aviso pelo WhatsApp" onClick={()=>setSharingCorrespondence(c)}><Send/></button>{c.status!=="Entregue"&&<button className="ok" title="Marcar como entregue" onClick={()=>deliverCorrespondence(c.id)}><CheckCircle2/></button>}<button className="danger" title="Excluir" onClick={()=>removeCorrespondence(c.id)}><Trash2/></button></div></div>})}</div>}</>}
   {tab==="residents"&&<><SectionTitle icon={<Users/>} title="Moradores por bloco e apartamento"/><div className="resident-block-summary card"><div className="resident-block-summary-head"><div><b>Moradores por bloco</b><small>Quantidade de moradores cadastrados no The Door</small></div><strong>{data.residents.length}</strong></div>{residentsByBlock.length===0?<div className="resident-block-empty">Nenhum morador cadastrado ainda.</div>:<div className="resident-block-grid">{residentsByBlock.map(b=><div className="resident-block-item" key={b.key}><span>{b.label}</span><b>{b.count}</b><small>{b.count===1?"morador":"moradores"}</small></div>)}</div>}</div><div className="toolbar"><div className="search"><Search/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Buscar nome, telefone, bloco ou apartamento..."/></div><button className="primary" onClick={()=>{setResidentEdit(null);setResidentUnit(null);setShowResident(true)}}><Plus/> Cadastrar morador</button></div><div className="unit-list">{Object.entries(data.residents.filter(r=>matchesSearch({...r,address:displayUnit(r.block,r.apt)},query)).reduce((groups,r)=>{const key=[r.block,r.street,r.quadra,r.apt].map(v=>(v||"").trim().toLowerCase()).join("|");if(!groups[key])groups[key]={key,block:r.block,street:r.street,quadra:r.quadra,apt:r.apt,residents:[]};groups[key].residents.push(r);return groups;},{})).sort((a,b)=>{const ab=Number(String(a[1].block||"").match(/\d+/)?.[0]||9999),bb=Number(String(b[1].block||"").match(/\d+/)?.[0]||9999);if(ab!==bb)return ab-bb;const aa=Number(String(a[1].apt||"").match(/\d+/)?.[0]||9999),ba=Number(String(b[1].apt||"").match(/\d+/)?.[0]||9999);return aa-ba;}).map(([key,u])=><div className="card unit-card" key={key}><div className="unit-heading"><div className="unit-icon"><MapPin/></div><div className="unit-title"><b>{displayUnit(u.block,u.apt)}</b><small>{[u.block&&`Bloco ${u.block}`,u.street,u.quadra&&`Quadra ${u.quadra}`].filter(Boolean).join(" • ")||"Endereço não informado"}</small><small>{u.residents.length} morador(es) cadastrado(s)</small></div><button className="unit-add" onClick={()=>{setResidentEdit(null);setResidentUnit(u);setShowResident(true)}}><UserPlus/> Adicionar</button></div><div className="unit-residents">{u.residents.map(r=><div className="resident-row" key={r.id}><div className="resident-info"><b>{r.name}</b><small>{r.relationship?`Vínculo: ${r.relationship} • `:""}WhatsApp: {r.phone||"Não informado"}</small>{r.email&&<small>E-mail: {r.email}</small>}{(r.carModel||r.carColor||r.plate)&&<small>Veículo: {[r.carModel,r.carColor,r.plate].filter(Boolean).join(" • ")}</small>}</div><div className="resident-actions"><button className="edit-resident" title="Editar morador" onClick={()=>{setResidentEdit(r);setResidentUnit(null);setShowResident(true)}}><Pencil/> Editar</button><button className="delete-resident" title="Excluir morador" onClick={()=>removeResident(r.id)}><Trash2/> Excluir</button></div></div>)}</div></div>)}</div>{data.residents.length===0&&<div className="empty">Nenhum morador cadastrado. Use “Cadastrar morador” para começar.</div>}</>}
   {tab==="notifications"&&<><SectionTitle icon={<MessageSquare/>} title="Central de Notificações"/><div className="notification-intro card"><b>{totalNotificationQueue} aviso(s) aguardando envio</b><small>Encomendas e correspondências identificadas aparecem aqui. O The Door agrupa encomendas por morador e permite editar a mensagem antes de abrir o WhatsApp.</small></div>{totalNotificationQueue===0?<div className="empty">Nenhum aviso pendente. Quando uma encomenda ou correspondência estiver pronta para avisar, ela aparecerá aqui.</div>:<><div className="section-title" style={{marginTop:16}}><PackagePlus/><h2>Encomendas</h2></div>{notificationQueue.length===0?<div className="empty">Nenhuma encomenda aguardando aviso.</div>:<div className="cards">{notificationGroups().map(group=>{const r=data.residents.find(x=>x.id===group[0].residentId);return <div className="card notification-card" key={group[0].residentId||group[0].id}><div className="order-main"><div className="code">{group.length} encomenda{group.length===1?"":"s"}</div><b>{r?.name||group[0].residentName||"Morador não vinculado"}</b><small>{r?displayUnit(r.block,r.apt):group[0].address||"Bloco/apartamento não informado"}</small><small>{group.map(o=>o.code).join(" • ")}</small><span className="badge">Aviso pendente</span></div><div className="notification-actions"><button onClick={()=>setEditingNotification(group[0])} title="Editar mensagem">Editar mensagem</button><button className="primary" onClick={()=>openGroupedNotification(group)}><Send size={16}/> Enviar {group.length===1?"aviso":"os avisos"}</button><button onClick={()=>{if(confirm(`Confirma que a mensagem de ${group.length} encomenda(s) foi enviada pelo WhatsApp?`))markNotificationGroupSent(group)}}><CheckCircle2 size={16}/> Marcar enviado</button></div></div>})}</div>}<div className="section-title" style={{marginTop:24}}><Mail/><h2>Correspondências</h2></div>{correspondenceNotificationQueue.length===0?<div className="empty">Nenhuma correspondência aguardando aviso.</div>:<div className="cards">{correspondenceNotificationQueue.map(c=>{const r=data.residents.find(x=>x.id===c.residentId);return <div className="card notification-card" key={c.id}><div className="order-main">{c.photo&&<img className="order-photo" src={c.photo} alt="Correspondência" style={{width:64,height:64,objectFit:"cover",borderRadius:10,flexShrink:0}}/>}<div className="code">{c.type||"Correspondência"}</div><b>{r?.name||c.residentName||"Morador não vinculado"}</b><small>{r?displayUnit(r.block,r.apt):c.address||"Bloco/apartamento não informado"}</small>{c.sender&&<small>Remetente: {c.sender}</small>}{c.tracking&&<small>Código: {c.tracking}</small>}<span className="badge">Aviso pendente</span></div><div className="notification-actions"><button onClick={()=>setEditingCorrespondenceNotification(c)} title="Editar mensagem">Editar mensagem</button><button className="primary" onClick={()=>openCorrespondenceNotification(c)}><Send size={16}/> Enviar aviso</button><button onClick={()=>{if(confirm("Confirma que a mensagem desta correspondência foi enviada pelo WhatsApp?"))markCorrespondenceNotificationSent(c.id)}}><CheckCircle2 size={16}/> Marcar enviado</button></div></div>})}</div>}</>}</>}
   {tab==="couriers"&&<><SectionTitle icon={<Truck/>} title="Entregadores"/><div className="toolbar"><button className="primary" onClick={()=>setShowCourier(true)}><Plus/> Cadastrar entregador</button></div><div className="cards">{data.couriers.map(c=><div className="card" key={c.id}><b>{c.name}</b><small>{c.company||"Sem empresa"} • {c.phone||"Sem telefone"}</small><small>Documento: {c.doc||"—"} • Placa: {c.plate||"—"}</small></div>)}</div></>}
   {tab==="history"&&<><SectionTitle icon={<History/>} title="Histórico de movimentações"/><div className="toolbar"><div className="search"><Search/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Buscar código The Door, rastreio, nota fiscal, morador ou apartamento..."/></div></div><OrderList orders={orders.filter(o=>["Retirada","Encaminhada à portaria"].includes(o.status)&&matchesSearch({...o,address:displayUnit(o.block,o.apt)},query))} data={data} onWhats={sendWhatsApp} onDeliver={deliver} onDelete={removeOrder} onShowQr={setQrOrder} onShowDetails={setDetailOrder} onConfirmPickup={sendPickupConfirmation}/></>}
  </main>
  {!showAdd&&<TheoSupport user={user} tenantId={tenantId} tenantName={tenantName} currentTab={tab} open={supportOpen} setOpen={setSupportOpen}/>}
  {!showAdd&&<AppNotificationHub user={user} tenantId={tenantId} pendingDispatchCount={totalNotificationQueue} onOpenSupport={()=>setSupportOpen(true)} onOpenDispatch={()=>setTab("notifications")} />}
  <nav className="bottom-nav">{[["home","Início",Home],["pending","Pendências",Clock],["orders","Encomendas",PackagePlus],["correspondence","Cartas",Mail],["menu","Menu",Menu]].map(([k,l,I])=><button className={tab===k?"active":""} onClick={()=>k==="menu"?setMenuOpen(true):setTab(k)} key={k}><span className="bottom-nav-icon"><I/>{k==="pending"&&totalNotificationQueue>0&&<span className="bottom-notification-count">{totalNotificationQueue>99?"99+":totalNotificationQueue}</span>}</span><span>{l}</span></button>)}</nav>
  {menuOpen&&<div className="menu-overlay" onClick={()=>setMenuOpen(false)}><div className="side-menu" onClick={e=>e.stopPropagation()}><div className="side-menu-head"><div><b>Menu</b><small>{tenantName||"Condomínio"}</small></div><button onClick={()=>setMenuOpen(false)}><X/></button></div><button className="menu-notifications" onClick={()=>{setTab("notifications");setMenuOpen(false)}}><MessageSquare/> <span>Avisos</span>{totalNotificationQueue>0&&<span className="notification-count">{totalNotificationQueue>99?"99+":totalNotificationQueue}</span>}</button><button onClick={()=>{setTab("residents");setMenuOpen(false)}}><Users/> Moradores</button><button onClick={()=>{setShowResidentImport(true);setMenuOpen(false)}}><Upload/> Importar moradores</button><button onClick={()=>{setTab("couriers");setMenuOpen(false)}}><Truck/> Entregadores</button><button onClick={()=>{setTab("history");setMenuOpen(false)}}><Clock/> Histórico</button><div className="menu-divider"/><button onClick={onLogout}><LogOut/> Sair</button></div></div>}
  {detailOrder&&<OrderDetailsModal order={detailOrder} data={data} onClose={()=>setDetailOrder(null)}/>}
  {identifyingOrder&&<IdentifyOrderModal order={identifyingOrder} data={data} onClose={()=>setIdentifyingOrder(null)} onConfirm={confirmIdentification}/>}
  {identifyingCorrespondence&&<IdentifyCorrespondenceModal item={identifyingCorrespondence} data={data} onClose={()=>setIdentifyingCorrespondence(null)} onConfirm={confirmCorrespondenceIdentification}/>}
  {showAdd&&<AddOrder data={data} onClose={()=>setShowAdd(false)} onSave={addOrder}/>}
  {showCorrespondence&&<CorrespondenceForm data={data} onClose={()=>setShowCorrespondence(false)} onSave={addCorrespondence}/>}
  {sharingCorrespondence&&<CorrespondenceShareModal correspondence={sharingCorrespondence} resident={data.residents.find(r=>r.id===sharingCorrespondence.residentId)} onClose={()=>setSharingCorrespondence(null)}/>}
  {editingNotification&&<EditNotification order={editingNotification} resident={data.residents.find(r=>r.id===editingNotification.residentId)} initialMessage={notificationMessage(editingNotification)} onClose={()=>setEditingNotification(null)} onSave={message=>saveEditedNotification(editingNotification.id,message)}/>}
  {editingCorrespondenceNotification&&<EditNotification order={editingCorrespondenceNotification} resident={data.residents.find(r=>r.id===editingCorrespondenceNotification.residentId)} initialMessage={correspondenceNotificationMessage(editingCorrespondenceNotification)} onClose={()=>setEditingCorrespondenceNotification(null)} onSave={message=>saveEditedCorrespondenceNotification(editingCorrespondenceNotification.id,message)}/>}
  {showResident&&<ResidentForm resident={residentEdit} unit={residentUnit} onClose={()=>{setShowResident(false);setResidentEdit(null);setResidentUnit(null)}} onSave={r=>{setData(d=>({...d,residents:residentEdit?d.residents.map(old=>old.id===residentEdit.id?{...old,...r,id:old.id}:old):[...d.residents,{...r,id:uid("mor")}] }));setShowResident(false);setResidentEdit(null);setResidentUnit(null);notify(residentEdit?"Morador atualizado com sucesso.":"Morador cadastrado no bloco e apartamento.")}}/>}
  {showResidentImport&&<ResidentImportModal onClose={()=>setShowResidentImport(false)} onImport={importResidentsFile}/>}
  {residentImportPreview&&<ResidentImportPreview preview={residentImportPreview} onClose={()=>setResidentImportPreview(null)} onConfirm={confirmResidentImport}/>}
  {showCourier&&<CourierForm onClose={()=>setShowCourier(false)} onSave={c=>{setData(d=>({...d,couriers:[...d.couriers,{...c,id:uid("ent")}] }));setShowCourier(false)}}/>}
  {scan&&<Scanner orders={orders} onClose={()=>setScan(false)} onRead={scannedCheckout}/>}
  {qrOrder&&<QrModal order={qrOrder} resident={data.residents.find(r=>r.id===qrOrder.residentId)} onClose={()=>setQrOrder(null)}/> }
  {pickupReceiptOrders.length>0&&<PickupReceiptModal orders={pickupReceiptOrders} residents={data.residents} onClose={()=>setPickupReceiptOrders([])}/> }
  {notice&&<div className="toast">{notice}</div>}
 </div>
}
function SectionTitle({icon,title}){return <div className="section-title">{icon}<h2>{title}</h2></div>}
function Dashboard({pending,orders,onAdd,onScan,onWhats,onDeliver,onForwardToPortaria,onDelete,onShowQr}){
 return <><div className="hero"><div><span className="eyebrow">PORTARIA</span><h1>Controle de encomendas</h1><p>Receba, notifique e dê baixa com QR Code.</p></div><div className="hero-buttons"><button className="primary" onClick={onAdd}><PackagePlus/> Nova encomenda</button><button onClick={onScan}><ScanLine/> Ler QR</button></div></div>
 <div className="stats"><Stat icon={<Clock/>} label="Aguardando" value={pending.length}/><Stat icon={<PackagePlus/>} label="Recebidas" value={orders.length}/><Stat icon={<MapPin/>} label="Na portaria" value={orders.filter(o=>o.status==="Encaminhada à portaria").length}/><Stat icon={<CheckCircle2/>} label="Retiradas" value={orders.filter(o=>o.status==="Retirada").length}/></div>
 <SectionTitle icon={<Clock/>} title="Aguardando retirada"/><OrderList orders={pending.slice(0,6)} data={null} onWhats={onWhats} onDeliver={onDeliver} onForwardToPortaria={onForwardToPortaria} onDelete={onDelete} onShowQr={onShowQr}/>
 </>}
function Stat({icon,label,value}){return <div className="stat">{icon}<div><small>{label}</small><strong>{value}</strong></div></div>}
function OrderList({orders,data,onWhats,onDeliver,onForwardToPortaria,onDelete,onShowQr,onShowDetails,onConfirmPickup,selectable=false,selectedIds=[],onToggleSelect}){
 if(!orders.length)return <div className="empty">Nenhuma encomenda encontrada.</div>;
 return <div className="cards">{orders.map(o=><OrderCard key={o.id} o={o} data={data} onWhats={onWhats} onDeliver={onDeliver} onForwardToPortaria={onForwardToPortaria} onDelete={onDelete} onShowQr={onShowQr} onShowDetails={onShowDetails} onConfirmPickup={onConfirmPickup} selectable={selectable} selected={selectedIds.includes(o.id)} onToggleSelect={onToggleSelect}/>)}</div>
}
function OrderCard({o,data,onWhats,onDeliver,onForwardToPortaria,onDelete,onShowQr,onShowDetails,onConfirmPickup,selectable=false,selected=false,onToggleSelect}){
 const resident=data?.residents?.find(r=>r.id===o.residentId); return <div className={`card order${selected?" selected-order":""}`}>{selectable&&o.status==="Pendente"&&<label className="order-select" title="Selecionar encomenda"><input type="checkbox" checked={selected} onChange={()=>onToggleSelect(o.id)}/></label>}{o.photo&&<img className="order-photo" src={o.photo} alt="Foto da encomenda" title="Toque para ampliar" onClick={()=>window.open(o.photo,"_blank")} style={{width:88,height:88,objectFit:"cover",borderRadius:10,flexShrink:0,cursor:"zoom-in"}}/>}<div className="order-main"><div className="code">Código The Door: {o.code}</div>{o.tracking&&<small>Código de barras/rastreio: {o.tracking}</small>}{o.invoice&&<small>Nota fiscal: {o.invoice}</small>}<b>{resident?.name||o.residentName||"Morador"}</b><small>{resident?`${displayUnit(resident.block,resident.apt)}${resident.street?` • ${resident.street}`:""}${resident.quadra?` • ${resident.quadra}`:""}`:o.address}</small><small>Recebida: {new Date(o.receivedAt).toLocaleString("pt-BR")}</small><span className={o.status==="Retirada"||o.status==="Encaminhada à portaria"?"badge done":"badge"}>{o.status}</span></div><div className="order-actions">{onShowDetails&&<button title="Ver detalhes da encomenda" onClick={()=>onShowDetails(o)}><Search/></button>}{onShowQr&&<button title="Ver QR Code próprio" onClick={()=>onShowQr(o)}><ScanLine/></button>}{(o.status==="Pendente"||o.status==="Encaminhada à portaria")&&<button title="WhatsApp" onClick={()=>onWhats(o)}><Send/></button>}{o.status==="Retirada"&&onConfirmPickup&&<button title="Enviar confirmação de retirada pelo WhatsApp" onClick={()=>onConfirmPickup(o,o.pickupMethod||"código de barras")}><Send/></button>}{o.status==="Pendente"&&o.identificationStatus==="identified"&&o.residentId&&onForwardToPortaria&&<button title="Encaminhar à portaria" onClick={()=>onForwardToPortaria(o.id)}><MapPin/></button>}{o.status==="Pendente"&&<button className="ok" title="Dar baixa manual" onClick={()=>onDeliver(o.id)}><CheckCircle2/></button>}<button className="danger" title="Excluir" onClick={()=>onDelete(o.id)}><Trash2/></button></div></div>
}
function OrderDetailsModal({order,data,onClose}){
 const resident=data.residents.find(r=>r.id===order.residentId);
 return <Modal title="Detalhes da encomenda" onClose={onClose}><div className="form order-details">
  {order.photo&&<img className="identify-photo" src={order.photo} alt="Foto da encomenda" title="Toque para ampliar" onClick={()=>window.open(order.photo,"_blank")} style={{cursor:"zoom-in"}}/>}
  <div className="ai-label-result">
   <b>Conferência da encomenda</b>
   <small>Morador: <strong>{resident?.name||order.residentName||"Não vinculado"}</strong></small>
   <small>Bloco / apartamento: <strong>{resident?displayUnit(resident.block,resident.apt):order.address||"Não informado"}</strong></small>
   <small>Código The Door: <strong>{order.code||"Não informado"}</strong></small>
   <small>Código de rastreio: <strong>{order.tracking||"Não informado"}</strong></small>
   <small>Nota fiscal: <strong>{order.invoice||"Não informada"}</strong></small>
   <small>Transportadora: <strong>{order.courier||order.aiLabel?.carrier||"Não informada"}</strong></small>
   <small>Status: <strong>{order.status||"Não informado"}</strong></small>
   <small>Recebida: <strong>{order.receivedAt?new Date(order.receivedAt).toLocaleString("pt-BR"):"Não informado"}</strong></small>
   {order.forwardedAt&&<small>Encaminhada à portaria: <strong>{new Date(order.forwardedAt).toLocaleString("pt-BR")}</strong></small>}{order.pickedAt&&<small>Retirada: <strong>{new Date(order.pickedAt).toLocaleString("pt-BR")}</strong></small>}
  </div>
  <button className="wide" onClick={()=>{if(order.photo)window.open(order.photo,"_blank")}} disabled={!order.photo}>Abrir foto da etiqueta</button>
 </div></Modal>
}
function Modal({title,children,onClose}){return <div className="overlay"><div className="modal"><div className="modalhead"><h3>{title}</h3><button onClick={onClose}>×</button></div>{children}</div></div>}
function AddOrder({data,onClose,onSave}){
 const [photo,setPhoto]=useState(""); const [busy,setBusy]=useState(false); const [error,setError]=useState("");
 async function handlePhoto(file){
  setError(""); if(!file)return;
  try{
   const dataUrl=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(file)});
   const img=await new Promise((resolve,reject)=>{const image=new Image();image.onload=()=>resolve(image);image.onerror=reject;image.src=dataUrl});
   const max=1280,scale=Math.min(1,max/Math.max(img.width,img.height));
   const canvas=document.createElement("canvas");canvas.width=Math.round(img.width*scale);canvas.height=Math.round(img.height*scale);canvas.getContext("2d").drawImage(img,0,0,canvas.width,canvas.height);
   setPhoto(canvas.toDataURL("image/jpeg",0.78));
  }catch{setError("Não foi possível carregar a foto. Tente novamente.")}
 }
 async function save(){
  if(!photo){setError("Tire a foto da etiqueta para receber a encomenda.");return}
  setBusy(true);setError("");
  try{await onSave({residentId:"",courier:"",tracking:"",description:"",observations:"",notificationChoice:"later",messageTemplate:"Olá, {morador}! Sua encomenda {codigo} está disponível para retirada na portaria. Informe o código {rastreio} ao atendente. Obrigado!",photo,residentName:"",address:"",identificationStatus:"pending"});}
  catch(e){console.error("Falha ao salvar foto da encomenda:",e);const code=e?.code||e?.message||"erro-desconhecido";setError(code==="permission-denied"?"O Firestore bloqueou o salvamento da foto. Atualize as regras do Firestore incluídas nesta versão.":code==="PHOTO_TOO_LARGE_FOR_FIRESTORE"?"A foto ainda ficou muito grande após a compressão. Tire outra foto mais próxima da etiqueta.":`Não foi possível salvar a foto (${code}). Confira a conexão e as regras do Firebase.`);}
  finally{setBusy(false)}
 }

 return <Modal title="Receber encomenda" onClose={onClose}><div className="form">
  <p className="hint">Tire somente a foto da etiqueta. A encomenda será enviada para <strong>Pendências</strong> e a identificação será feita lá.</p>
  <label>Foto da encomenda / etiqueta<input type="file" accept="image/*" capture="environment" onChange={e=>handlePhoto(e.target.files?.[0])}/></label>
  {photo&&<div className="ai-label-panel"><img src={photo} alt="Prévia da etiqueta"/><div className="ai-label-status">Foto pronta. Ao confirmar, a encomenda vai para Pendências.</div></div>}
  {error&&<p className="hint">{error}</p>}
  <button className="primary wide" disabled={!photo||busy} onClick={save}>{busy?"Salvando...":"Enviar para Pendências"}</button>
 </div></Modal>
}

function PendingIdentification({data,onOpen,onAnalyze}){
 const pending=data.orders.filter(o=>o.status==="Pendente"&&o.identificationStatus!=="identified");
 const [running,setRunning]=useState({});
 useEffect(()=>{
  const target=pending.find(o=>o.photo&&!o.aiLabel&&o.identificationStatus!=="reading");
  if(target&&!running[target.id]){
   setRunning(v=>({...v,[target.id]:true}));
   Promise.resolve(onAnalyze(target)).finally(()=>setRunning(v=>{const n={...v};delete n[target.id];return n;}));
  }
 },[pending.map(o=>o.id+o.identificationStatus+!!o.aiLabel).join("|")]);
 return <><SectionTitle icon={<Clock/>} title="Pendências"/><p className="hint">As fotos entram aqui automaticamente. A leitura da etiqueta acontece sem precisar preencher o cadastro manualmente.</p>{pending.length===0?<div className="empty">Nenhuma encomenda aguardando identificação.</div>:<div className="cards">{pending.map(o=>{const ai=o.aiLabel||{};const resident=data.residents.find(r=>r.id===o.residentId);return <div className="card pending-identification" key={o.id}>{o.photo&&<img className="order-photo" src={o.photo} alt="Etiqueta" title="Toque para ampliar" onClick={()=>window.open(o.photo,"_blank")} style={{width:120,height:120,objectFit:"cover",borderRadius:10,cursor:"zoom-in"}}/>}<div className="order-main"><div className="code">{o.code}</div><b>{ai.matchedResidentName||o.residentName||"Destinatário ainda não confirmado"}</b><small>{ai.tracking||o.tracking?`Rastreio: ${ai.tracking||o.tracking}`:"Rastreio: aguardando leitura"}</small>{(ai.invoice||o.invoice)&&<small>Nota fiscal: {ai.invoice||o.invoice}</small>}<small>{ai.carrier||o.courier?`Transportadora: ${ai.carrier||o.courier}`:"Transportadora: aguardando leitura"}</small><small>{ai.block||resident?.block?`Bloco: ${ai.block||resident?.block}`:"Bloco: aguardando"} • {ai.apt||resident?.apt?`Apto: ${ai.apt||resident?.apt}`:"Apto: aguardando"}</small><span className="badge">{o.identificationStatus==="reading"||running[o.id]?"IA lendo etiqueta...":"Pronto para identificação"}</span></div><div className="order-actions"><button className="primary" onClick={()=>onOpen(o)} disabled={o.identificationStatus==="reading"}>Identificar encomenda</button></div></div>})}</div>}</>
}

function IdentifyOrderModal({order,data,onClose,onConfirm}){
 const ai=order.aiLabel||{};
 const [block,setBlock]=useState(ai.block||"");
 const [apt,setApt]=useState(ai.apt||"");
 const unitPeople=residentsAtUnit(data.residents,block,apt);
 const initialResident=ai.unitResidentId||order.residentId||"";
 const [selected,setSelected]=useState(initialResident);
 const [tracking,setTracking]=useState(ai.tracking||order.tracking||"");
 const [invoice,setInvoice]=useState(ai.invoice||order.invoice||"");
 const [handwrittenChoice,setHandwrittenChoice]=useState("");
 const [residentConfirmed,setResidentConfirmed]=useState(false);
 const [saveAlias,setSaveAlias]=useState(false);
 const unitCandidates=unitPeople.length?unitPeople:data.residents.filter(r=>!block&&!apt&&nameMatchesResident(ai.recipientName,r)>=.45);
 const ranked=[...unitCandidates].sort((a,b)=>nameMatchesResident(ai.recipientName,b)-nameMatchesResident(ai.recipientName,a));
 const current=data.residents.find(r=>r.id===selected);
 const mismatch=!!(current&&ai.recipientName&&nameMatchesResident(ai.recipientName,current)<.72);
 return <Modal title="Conferir destinatário da encomenda" onClose={onClose}><div className="form">
 {order.photo&&<img className="identify-photo" src={order.photo} alt="Etiqueta da encomenda" title="Toque para ampliar" onClick={()=>window.open(order.photo,"_blank")} style={{cursor:"zoom-in"}}/>}
 <div className="ai-label-result"><b>Dados identificados</b><small>Nome impresso na etiqueta: <strong>{ai.recipientName||"Não identificado"}</strong></small><small>Unidade sugerida: <strong>{block||"?"} / {apt||"?"}</strong></small><small>Transportadora: <strong>{ai.carrier||order.courier||"Não identificada"}</strong></small><small>Rastreio: <strong>{tracking||"Não identificado"}</strong></small><small>Nota fiscal: <strong>{invoice||"Não identificada"}</strong></small></div>
 <div className="ai-label-result"><b>Leitura de QR Code e código de barras</b><small>{ai.barcodeMessage||"Leitura complementar não executada nesta análise."}</small>{(ai.barcodeValues||[]).map((item,i)=><div className="barcode-candidate" key={`${item.format}-${i}`}><small><strong>{item.format}</strong> · {item.value}</small>{item.value===ai.barcodeTracking&&<button type="button" className="secondary small" onClick={()=>setTracking(item.value)}>Usar como rastreio</button>}</div>)}{ai.trackingConflict&&<div className="notice warning">O código lido no código de barras é diferente do rastreio encontrado pelo OCR. Confira a foto e escolha manualmente qual informação está correta. OCR: {ai.ocrTracking} · Código: {ai.barcodeTracking}</div>}</div>
 {(ai.handwrittenUnitCandidates||[]).length>0&&<div className="ai-label-result"><b>Possíveis anotações manuscritas</b><small>Confira a fotografia antes de escolher. O OCR não garante que o texto seja manuscrito.</small>{ai.handwrittenUnitCandidates.map((c,i)=><label key={`${c.block}-${c.apt}-${i}`} className="radio-row"><input type="radio" name="handwrittenUnit" checked={handwrittenChoice===`${c.block}|${c.apt}`} onChange={()=>{setHandwrittenChoice(`${c.block}|${c.apt}`);setBlock(c.block);setApt(c.apt);setSelected("");setResidentConfirmed(false);}}/><span><strong>{c.block}-{c.apt}</strong> · {c.region}</span></label>)}</div>}
 <label>Bloco anotado na encomenda<input value={block} onChange={e=>{setBlock(e.target.value);setSelected("");setResidentConfirmed(false);}} placeholder="Ex.: 11"/></label>
 <label>Apartamento anotado na encomenda<input value={apt} onChange={e=>{setApt(e.target.value);setSelected("");setResidentConfirmed(false);}} placeholder="Ex.: 304"/></label>
 <label>Código de rastreio<input value={tracking} onChange={e=>setTracking(e.target.value)} placeholder="Código de rastreio"/></label>
 <label>Nota fiscal<input value={invoice} onChange={e=>setInvoice(e.target.value)} placeholder="Número da nota fiscal"/></label>
 <label>Moradores cadastrados nesta unidade<select value={selected} onChange={e=>{setSelected(e.target.value);setResidentConfirmed(false);setSaveAlias(false);}}><option value="">Selecione o morador...</option>{ranked.map(r=><option key={r.id} value={r.id}>{r.name} · {displayUnit(r.block,r.apt)}</option>)}</select></label>
 {block&&apt&&unitPeople.length===0&&<div className="notice warning">Não há morador cadastrado nesta unidade. Confira a anotação ou corrija o cadastro antes de confirmar.</div>}
 {unitPeople.length>1&&<div className="notice warning">Há mais de um morador cadastrado nesta unidade. Escolha quem receberá a encomenda.</div>}
 {mismatch&&<div className="notice warning"><strong>Nome diferente do cadastro.</strong><p>O nome impresso é “{ai.recipientName}”, mas a unidade pertence a “{current?.name}”. Isso pode acontecer quando a encomenda está em nome de um familiar ou outra pessoa.</p><label className="check-row"><input type="checkbox" checked={residentConfirmed} onChange={e=>setResidentConfirmed(e.target.checked)}/> Confirmei diretamente com o morador que ele está aguardando esta encomenda.</label>{residentConfirmed&&<label className="check-row"><input type="checkbox" checked={saveAlias} onChange={e=>setSaveAlias(e.target.checked)}/> Salvar “{ai.recipientName}” como nome alternativo autorizado desta unidade para futuras conferências.</label>}</div>}
 {current&&<div className="ai-confirm">✓ Morador selecionado: {current.name} — {displayUnit(current.block,current.apt)}</div>}
 <button className="primary wide" disabled={!selected||(mismatch&&!residentConfirmed)} onClick={()=>onConfirm(order,selected,{tracking,invoice,block,apt,handwrittenChoice,nameConfirmed:residentConfirmed,saveAlias,printedRecipient:ai.recipientName||""})}>Confirmar identificação</button>
 </div></Modal>
}

function EditNotification({order,resident,initialMessage,onClose,onSave}){
 const [message,setMessage]=useState(initialMessage||"");
 return <Modal title="Editar mensagem do aviso" onClose={onClose}><div className="form"><p className="hint">Encomenda {order.code} • {resident?.name||order.residentName||"Morador não vinculado"}. A alteração será guardada no The Door e usada quando abrir o WhatsApp.</p><label>Mensagem para o morador<textarea rows={7} value={message} onChange={e=>setMessage(e.target.value)} placeholder="Escreva a mensagem"/></label><button className="primary wide" onClick={()=>{if(!message.trim()){alert("A mensagem não pode ficar vazia.");return}onSave(message)}}>Salvar mensagem</button></div></Modal>
}

function CorrespondenceShareModal({correspondence,resident,onClose}){
 const defaultMessage=()=>{
  const name=resident?.name||correspondence.residentName||"morador";
  const type=correspondence.type||"correspondência";
  const sender=correspondence.sender?` Remetente: ${correspondence.sender}.`:"";
  const tracking=correspondence.tracking?` Código de rastreio: ${correspondence.tracking}.`:"";
  return `Olá, ${name}! Sua ${type.toLowerCase()} foi recebida na portaria e está disponível para retirada.${sender}${tracking} Por favor, compareça à portaria para retirar. Obrigado!`;
 };
 const [message,setMessage]=useState(defaultMessage);
 const send=async()=>{if(!message.trim()){alert("A mensagem não pode ficar vazia.");return}if(!resident?.phone){alert("O morador não possui telefone/WhatsApp cadastrado.");return}
  try{if(correspondence.photo&&navigator.share&&navigator.canShare){const blob=await (await fetch(correspondence.photo)).blob();const file=new File([blob],`The-Door-${correspondence.id}.jpg`,{type:blob.type||"image/jpeg"});if(navigator.canShare({files:[file]})){await navigator.share({files:[file],title:`The Door - ${correspondence.type||"Correspondência"}`,text:message});notify("Foto e mensagem preparadas para compartilhamento.");onClose();return;}}}catch(e){}
  if(!openWhatsAppChat(resident.phone,message)){window.open("https://wa.me/?text="+encodeURIComponent(message),"_blank");}onClose();};
 return <Modal title="Mensagem ao morador" onClose={onClose}><div className="form"><p className="hint">Edite a mensagem antes de abrir o WhatsApp. Se houver foto, ela será compartilhada junto com a mensagem.</p>{correspondence.photo&&<img className="identify-photo" src={correspondence.photo} alt="Foto da correspondência"/>}<label>Mensagem<textarea rows={9} value={message} onChange={e=>setMessage(e.target.value)} style={{width:"100%",boxSizing:"border-box"}}/></label><button className="primary wide" onClick={send}><Send/> Abrir WhatsApp</button></div></Modal>;
}

function PendingCorrespondence({data,onOpen,onAnalyze}){
 const pending=data.correspondences.filter(c=>c.status==="Pendente");
 const [running,setRunning]=useState({});
 useEffect(()=>{
  const target=pending.find(c=>c.photo&&!c.aiLabel&&c.identificationStatus!=="reading");
  if(target&&!running[target.id]){setRunning(v=>({...v,[target.id]:true}));Promise.resolve(onAnalyze(target)).finally(()=>setRunning(v=>{const n={...v};delete n[target.id];return n;}));}
 },[pending.map(c=>c.id+":"+(c.identificationStatus||"")+(c.aiLabel?"1":"0")).join("|")]);
 if(!pending.length)return null;
 return <><div className="section-title" style={{marginTop:4}}><Clock/><h2>Pendências de correspondências ({pending.length})</h2></div><div className="cards">{pending.map(c=><div className="card order" key={c.id}>{c.photo&&<img className="order-photo" src={c.photo} alt="Correspondência" style={{width:88,height:88,objectFit:"cover",borderRadius:10,flexShrink:0}}/>}<div className="order-main"><div className="code">{c.identificationStatus==="reading"?"Lendo etiqueta...":"Aguardando identificação"}</div><b>{c.aiLabel?.matchedResidentName||c.residentName||"Destinatário não identificado"}</b><small>{c.aiLabel?.block||c.address?.split("/")?.[0]||"Bloco não identificado"} • Apto {c.aiLabel?.apt||c.address?.split("/")?.[1]||"não identificado"}</small><small>{c.aiLabel?.tracking||c.tracking?`Código: ${c.aiLabel?.tracking||c.tracking}`:"Código não identificado"}</small><small>{c.aiLabel?.carrier||c.carrier?`Transportadora: ${c.aiLabel?.carrier||c.carrier}`:"Transportadora não identificada"}</small><span className="badge">{c.identificationStatus==="reading"?"IA lendo":"Pendente"}</span></div><div className="order-actions"><button className="primary" disabled={c.identificationStatus==="reading"} title="Identificar correspondência" onClick={()=>onOpen(c)}>{c.identificationStatus==="reading"?"Lendo...":"Identificar"}</button></div></div>)}</div></>;
}

function IdentifyCorrespondenceModal({item,data,onClose,onConfirm}){
 const [selected,setSelected]=useState(item.residentId||item.aiLabel?.matchedResidentId||"");
 const ai=item.aiLabel||{};
 const ranked=data.residents.map(r=>({r,score:scoreResidentAgainstLabel(r,ai.ocrText||ai.recipientName||item.residentName||"")})).sort((a,b)=>b.score-a.score).slice(0,5);
 const current=data.residents.find(r=>r.id===selected);
 return <Modal title="Identificar correspondência" onClose={onClose}><div className="form">{item.photo&&<img className="identify-photo" src={item.photo} alt="Foto da correspondência"/>}<div className="ai-label-result"><b>Leitura da correspondência</b><small>Destinatário: <strong>{ai.matchedResidentName||ai.recipientName||"Não identificado"}</strong></small><small>Bloco: <strong>{ai.block||"Não identificado"}</strong></small><small>Apartamento: <strong>{ai.apt||"Não identificado"}</strong></small><small>Remetente: <strong>{ai.sender||item.sender||"Não identificado"}</strong></small><small>Tipo: <strong>{ai.type||item.type||"Carta"}</strong></small><small>Rastreio: <strong>{ai.tracking||item.tracking||"Não identificado"}</strong></small><small>Transportadora: <strong>{ai.carrier||item.carrier||"Não identificada"}</strong></small></div><label>Confirme o morador<select value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Selecione...</option>{ranked.map(({r,score})=><option key={r.id} value={r.id}>{r.block}/{r.apt} · {r.name} — {Math.round(score*100)}%</option>)}</select></label>{current&&<div className="ai-confirm">✓ {current.name} — {displayUnit(current.block,current.apt)}</div>}<button className="primary wide" disabled={!selected} onClick={()=>onConfirm(item,selected)}>Confirmar identificação</button></div></Modal>
}

function CorrespondenceForm({data,onClose,onSave}){
 const [photo,setPhoto]=useState(""); const [busy,setBusy]=useState(false); const [error,setError]=useState("");
 async function handlePhoto(file){
  setError(""); if(!file)return;
  try{const dataUrl=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(file)});const img=await new Promise((resolve,reject)=>{const image=new Image();image.onload=()=>resolve(image);image.onerror=reject;image.src=dataUrl});const max=1280,scale=Math.min(1,max/Math.max(img.width,img.height));const canvas=document.createElement("canvas");canvas.width=Math.round(img.width*scale);canvas.height=Math.round(img.height*scale);canvas.getContext("2d").drawImage(img,0,0,canvas.width,canvas.height);setPhoto(canvas.toDataURL("image/jpeg",0.78));}
  catch{setError("Não foi possível carregar a foto. Tente novamente.")}
 }
 async function save(){if(!photo){setError("Tire a foto da correspondência para continuar.");return}setBusy(true);setError("");try{await onSave({photo,type:"Carta",sender:"",tracking:"",observations:"",residentId:"",residentName:"",address:""});}catch(e){console.error(e);setError(e.code==="storage/unauthorized"?"O Firebase Storage bloqueou o envio. Publique as regras de Storage fornecidas no ZIP.":"Não foi possível salvar a foto na nuvem. Confira se o Firebase Storage está ativado.");}finally{setBusy(false)}}
 return <Modal title="Receber correspondência" onClose={onClose}><div className="form"><p className="hint">Tire somente a foto da correspondência. Ela irá para <strong>Pendências</strong> e o The Door fará a leitura da etiqueta automaticamente.</p><label>Foto da correspondência / etiqueta<input type="file" accept="image/*" capture="environment" onChange={e=>handlePhoto(e.target.files?.[0])}/></label>{photo&&<div className="ai-label-panel"><img src={photo} alt="Prévia da correspondência"/><div className="ai-label-status">Foto pronta. Ao confirmar, a correspondência vai para Pendências.</div></div>}{error&&<p className="hint">{error}</p>}<button className="primary wide" disabled={!photo||busy} onClick={save}>{busy?"Salvando...":"Enviar para Pendências"}</button></div></Modal>
}
function ResidentImportModal({onClose,onImport}){
 const [file,setFile]=useState(null); const [busy,setBusy]=useState(false);
 const submit=async()=>{if(!file)return;setBusy(true);await onImport(file);setBusy(false)};
 return <Modal title="Importar moradores" onClose={onClose}><div className="form"><p className="hint">Selecione o PDF original do cadastro ou um CSV. Antes de gravar no Firebase, o The Door mostrará uma pré-visualização com a quantidade encontrada e possíveis linhas incompletas ou observações.</p><label>Arquivo de moradores<input type="file" accept=".pdf,.csv,text/csv,application/pdf" onChange={e=>setFile(e.target.files?.[0]||null)}/></label>{file&&<div className="ai-label-panel"><b>{file.name}</b><small>{(file.size/1024/1024).toFixed(2)} MB</small></div>}<button className="primary wide" disabled={!file||busy} onClick={submit}><Upload/> {busy?"Lendo cadastro...":"Pré-visualizar importação"}</button></div></Modal>;
}
function ResidentImportPreview({preview,onClose,onConfirm}){
 const blockEntries=Object.entries(preview.blocks||{}).sort((a,b)=>String(a[0]).localeCompare(String(b[0]),"pt-BR",{numeric:true}));
 return <Modal title="Pré-visualização da importação" onClose={onClose}><div className="form">
  <div className="import-summary"><div className="import-total"><strong>{preview.residents.length}</strong><span>moradores encontrados</span></div><div className="import-source"><b>{preview.fileName}</b><small>{preview.sourceLines||0} linhas analisadas</small></div></div>
  <div className="import-summary"><div className="import-total"><strong>{preview.withPhone||0}</strong><span>com WhatsApp encontrado</span></div><div className="import-total"><strong>{preview.withoutPhone||0}</strong><span>sem telefone no PDF</span></div><div className="import-total"><strong>{preview.duplicatesRemoved||0}</strong><span>duplicidades consolidadas</span></div></div>
  <div className="import-blocks"><b>Distribuição por bloco</b>{blockEntries.length?blockEntries.map(([block,count])=><div className="import-block-row" key={block}><span>Bloco {block}</span><strong>{count}</strong></div>):<small>Nenhum bloco identificado.</small>}</div>
  {preview.warnings?.length>0&&<div className="import-warning"><b>⚠ {preview.warnings.length} linha(s) precisam de atenção</b><small>Foram encontradas linhas com observações como “se mudou”, “não mora” ou dados incompletos. Elas não serão gravadas automaticamente.</small><details><summary>Ver linhas ignoradas</summary><div className="import-warning-list">{preview.warnings.slice(0,30).map((line,i)=><div key={i}>{line}</div>)}{preview.warnings.length>30&&<small>... e mais {preview.warnings.length-30} linha(s)</small>}</div></details></div>}
  <div className="import-actions"><button onClick={onClose}>Cancelar</button><button className="primary" onClick={onConfirm}>Confirmar importação</button></div>
 </div></Modal>;
}
function ResidentForm({resident,unit,onClose,onSave}){
 const [f,setF]=useState(()=>resident?{name:resident.name||"",phone:resident.phone||"",email:resident.email||"",cpf:resident.cpf||"",block:resident.block||"",street:resident.street||"",quadra:resident.quadra||"",apt:resident.apt||"",relationship:resident.relationship||"",carModel:resident.carModel||"",carColor:resident.carColor||"",plate:resident.plate||""}:{name:"",phone:"",email:"",cpf:"",block:unit?.block||"",street:unit?.street||"",quadra:unit?.quadra||"",apt:unit?.apt||"",relationship:"",carModel:"",carColor:"",plate:""});
 const labels={name:"Nome do morador",phone:"Telefone / WhatsApp",email:"E-mail",cpf:"CPF",block:"Bloco",street:"Rua",quadra:"Quadra",apt:"Apartamento",relationship:"Parentesco / vínculo com o proprietário",carModel:"Modelo do carro",carColor:"Cor do carro",plate:"Placa"};
 const placeholders={name:"Nome completo",phone:"DDD + telefone",email:"morador@email.com",cpf:"000.000.000-00",block:"Ex.: 1",street:"Ex.: Rua 02",quadra:"Ex.: Q1",apt:"Ex.: 101",carModel:"Ex.: Onix",carColor:"Ex.: Prata",plate:"Ex.: ABC1D23"};
 const inputType={email:"email"};
 return <Modal title={resident?"Editar morador":"Cadastrar morador no bloco e apartamento"} onClose={onClose}><div className="form">
 <p className="hint">{resident?"Altere os dados do morador. Além dos dados de contato, você pode manter CPF e informações do veículo para a futura plataforma oficial do condomínio.":"Preencha os dados do morador. CPF e informações do veículo ficam registrados no cadastro para uso administrativo do condomínio."}</p>
 <div className="form-section-title">Dados pessoais e contato</div>
 <label>Nome do morador<input value={f.name} onChange={e=>setF({...f,name:e.target.value})} required placeholder={placeholders.name}/></label>
 <label>Telefone / WhatsApp<input value={f.phone} onChange={e=>setF({...f,phone:e.target.value})} placeholder={placeholders.phone}/></label>
 <label>E-mail<input type="email" value={f.email} onChange={e=>setF({...f,email:e.target.value})} placeholder={placeholders.email}/></label>
 <label>CPF<input value={f.cpf} onChange={e=>setF({...f,cpf:e.target.value})} placeholder={placeholders.cpf}/></label>
 <div className="form-section-title">Endereço</div>
 <div className="form-grid-2"><label>Bloco<input value={f.block} onChange={e=>setF({...f,block:e.target.value})} placeholder={placeholders.block}/></label><label>Apartamento<input value={f.apt} onChange={e=>setF({...f,apt:e.target.value})} placeholder={placeholders.apt}/></label></div>
 <label>Rua<input value={f.street} onChange={e=>setF({...f,street:e.target.value})} placeholder={placeholders.street}/></label>
 <label>Quadra<input value={f.quadra} onChange={e=>setF({...f,quadra:e.target.value})} placeholder={placeholders.quadra}/></label>
 <label>Parentesco / vínculo com o proprietário<select value={f.relationship} onChange={e=>setF({...f,relationship:e.target.value})}><option value="">Selecione</option><option>Proprietário</option><option>Inquilino</option><option>Esposa</option><option>Esposo</option><option>Filho</option><option>Filha</option><option>Pai</option><option>Mãe</option><option>Irmão</option><option>Irmã</option><option>Neto</option><option>Neta</option><option>Parente</option><option>Morador autorizado</option><option>Outro</option></select></label>
 <div className="form-section-title">Veículo</div>
 <div className="form-grid-2"><label>Modelo do carro<input value={f.carModel} onChange={e=>setF({...f,carModel:e.target.value})} placeholder={placeholders.carModel}/></label><label>Cor do carro<input value={f.carColor} onChange={e=>setF({...f,carColor:e.target.value})} placeholder={placeholders.carColor}/></label></div>
 <label>Placa<input value={f.plate} onChange={e=>setF({...f,plate:e.target.value.toUpperCase()})} placeholder={placeholders.plate}/></label>
 <button className="primary wide" onClick={()=>{if(!f.name.trim()){alert("Informe o nome do morador.");return}onSave({...f,name:f.name.trim(),phone:f.phone.trim(),email:f.email.trim(),cpf:f.cpf.trim(),relationship:f.relationship.trim(),carModel:f.carModel.trim(),carColor:f.carColor.trim(),plate:f.plate.trim().toUpperCase()})}}>{resident?"Salvar alterações":"Cadastrar morador"}</button></div></Modal>
}

function CourierForm({onClose,onSave}){const [f,setF]=useState({name:"",company:"",phone:"",doc:"",plate:""});return <Modal title="Cadastrar entregador" onClose={onClose}><div className="form">{Object.keys(f).map(k=><label key={k}>{({name:"Nome",company:"Empresa",phone:"Telefone",doc:"Documento",plate:"Placa"})[k]}<input value={f[k]} onChange={e=>setF({...f,[k]:e.target.value})}/></label>)}<button className="primary wide" onClick={()=>onSave(f)}>Salvar entregador</button></div></Modal>}
function Scanner({orders,onClose,onRead,title="Ler código de barras ou QR Code",receiveMode=false}){
 const [msg,setMsg]=useState(receiveMode?"Aponte a câmera para o código de barras da etiqueta.":"Escaneie o código The Door ou o rastreio da etiqueta.");
 const finished=useRef(false);
 useEffect(()=>{
  let active=true;
  let started=false;
  const formats=[Html5QrcodeSupportedFormats.QR_CODE,Html5QrcodeSupportedFormats.CODE_128,Html5QrcodeSupportedFormats.CODE_39,Html5QrcodeSupportedFormats.CODE_93,Html5QrcodeSupportedFormats.EAN_13,Html5QrcodeSupportedFormats.EAN_8,Html5QrcodeSupportedFormats.UPC_A,Html5QrcodeSupportedFormats.UPC_E,Html5QrcodeSupportedFormats.ITF,Html5QrcodeSupportedFormats.CODABAR];
  const reader=new Html5Qrcode("qr-reader",{formatsToSupport:formats,verbose:false});
  async function stopCamera(){
   try{if(started && reader.isScanning) await reader.stop();}catch{}
   try{reader.clear();}catch{}
   started=false;
  }
  reader.start({facingMode:"environment"},{fps:10,qrbox:(viewWidth,viewHeight)=>({width:Math.min(280,Math.max(180,viewWidth-32)),height:Math.min(160,Math.max(100,Math.floor(viewHeight/3)))}),aspectRatio:1.777},async text=>{
   if(!active||finished.current)return;
   finished.current=true;
   setMsg("Código lido. Finalizando câmera...");
   await stopCamera();
   if(!active)return;
   try{onRead(text)}catch{}
  },()=>{}).then(()=>{started=true;}).catch(()=>{
   if(active)setMsg("Não foi possível abrir a câmera. Confira a permissão do navegador e tente novamente.");
  });
  return ()=>{
   active=false;
   if(reader.isScanning){reader.stop().then(()=>{try{reader.clear()}catch{}}).catch(()=>{});}
   else {try{reader.clear()}catch{}}
  };
 },[]);
 return <Modal title={title} onClose={onClose}><div id="qr-reader" style={{width:"100%",minHeight:180}}></div><p className="scanmsg">{msg}</p><p className="hint">Compatível com QR Code e formatos comuns de barras. Alguns códigos logísticos podem exigir um leitor físico compatível.</p><button type="button" onClick={onClose}>Fechar leitor</button></Modal>
}
function PickupReceiptModal({orders,residents,onClose}){
 const [qrMap,setQrMap]=useState({});
 const [captionMap,setCaptionMap]=useState(()=>Object.fromEntries(orders.map(o=>[o.id,""])));
 useEffect(()=>{
  let alive=true;
  Promise.all(orders.map(async o=>[o.id,await QRCode.toDataURL(o.code,{width:360,margin:2,errorCorrectionLevel:"M"})])).then(entries=>{if(alive)setQrMap(Object.fromEntries(entries))}).catch(()=>{});
  return()=>{alive=false};
 },[orders]);
 const defaultCaptionFor=o=>{
  const r=residents.find(x=>x.id===o.residentId);
  const name=r?.name||o.residentName||"morador";
  return `Olá, ${name}! Informamos que a encomenda ${o.code} foi retirada na portaria e está sendo encaminhada ao morador. Este é o comprovante de retirada da encomenda. Obrigado!`;
 };
 const captionFor=o=>captionMap[o.id]||defaultCaptionFor(o);
 const shareOne=async o=>{
  const src=qrMap[o.id]; if(!src)return;
  const caption=captionFor(o);
  try{
   const blob=await (await fetch(src)).blob();
   const file=new File([blob],`The-Door-Comprovante-${o.code}.png`,{type:"image/png"});
   if(navigator.share&&navigator.canShare&&navigator.canShare({files:[file]})){await navigator.share({files:[file],title:`Comprovante de retirada - ${o.code}`,text:caption});return;}
  }catch(e){}
  const r=residents.find(x=>x.id===o.residentId);
  const url=whatsappUrl(r?.phone,caption);
  if(url)window.open(url,"_blank");
  else window.open("https://wa.me/?text="+encodeURIComponent(caption),"_blank");
 };
 const print=()=>{
  const blocks=orders.map(o=>{const r=residents.find(x=>x.id===o.residentId);const src=qrMap[o.id]||"";return `<section style="page-break-after:always;text-align:center;font-family:Arial,sans-serif;padding:30px"><h1 style="margin:0 0 8px">THE DOOR</h1><h2>Comprovante de retirada</h2><img src="${src}" style="width:280px;height:280px"/><h3>${o.code}</h3><p style="font-size:16px">${r?.name||o.residentName||"Morador"}</p><p>${r?`Bloco ${r.block||"—"} • Apto ${r.apt||"—"}`:o.address||""}</p><p style="max-width:520px;margin:20px auto;line-height:1.5">${captionFor(o)}</p><small>Retirada em ${o.pickedAt?new Date(o.pickedAt).toLocaleString("pt-BR"):new Date().toLocaleString("pt-BR")}</small></section>`}).join("");
  const w=window.open("","_blank"); if(!w)return; w.document.write(`<html><head><title>Comprovante The Door</title></head><body>${blocks}</body></html>`);w.document.close();w.focus();setTimeout(()=>w.print(),300);
 };
 return <Modal title={orders.length>1?"Comprovantes de retirada":"Comprovante de retirada"} onClose={onClose}>
  <div className="pickup-receipts">
   {orders.map(o=>{const r=residents.find(x=>x.id===o.residentId);return <div className="pickup-receipt" key={o.id}>
    <div className="pickup-receipt-brand"><img src={brandIcon} alt="The Door"/><div><b>THE DOOR</b><small>Comprovante de retirada</small></div></div>
    <div className="pickup-status"><CheckCircle2/> Retirada registrada</div>
    {qrMap[o.id]?<img className="pickup-qr" src={qrMap[o.id]} alt={`QR Code ${o.code}`}/>:<div className="pickup-qr-loading">Gerando QR Code...</div>}
    <strong className="pickup-code">{o.code}</strong>
    <p className="pickup-resident">{r?.name||o.residentName||"Morador"}</p>
    <p className="pickup-unit">{r?displayUnit(r.block,r.apt):o.address||"Bloco/apartamento não informado"}</p>
    {o.tracking&&<p className="pickup-tracking">Rastreio: {o.tracking}</p>}
    <div className="pickup-caption"><label style={{display:"block"}}><span style={{display:"block",marginBottom:6}}>Mensagem ao morador</span><textarea rows={6} value={captionFor(o)} onChange={e=>setCaptionMap(m=>({...m,[o.id]:e.target.value}))} style={{width:"100%",boxSizing:"border-box",background:"#111",color:"#eee",border:"1px solid #57452f",borderRadius:10,padding:10,font: "inherit",lineHeight:1.45}}/></label></div>
    <small className="pickup-date">Retirada em {o.pickedAt?new Date(o.pickedAt).toLocaleString("pt-BR"):new Date().toLocaleString("pt-BR")}</small>
    <div className="pickup-actions"><button className="primary wide" onClick={()=>shareOne(o)}><Send/> Compartilhar comprovante</button><button className="wide" onClick={()=>{const r=residents.find(x=>x.id===o.residentId);const url=whatsappUrl(r?.phone,captionFor(o));if(url)window.open(url,"_blank");else window.open("https://wa.me/?text="+encodeURIComponent(captionFor(o)),"_blank")}}><MessageSquare/> Enviar legenda pelo WhatsApp</button></div>
   </div>})}
   <button className="wide receipt-print" onClick={print}>Imprimir comprovante{orders.length>1?"s":""}</button>
  </div>
 </Modal>;
}

function QrModal({order,resident,onClose}){
 const [src,setSrc]=useState("");const [error,setError]=useState("");
 useEffect(()=>{let alive=true;QRCode.toDataURL(order.code,{width:320,margin:2,errorCorrectionLevel:"M"}).then(url=>{if(alive)setSrc(url)}).catch(()=>setError("Não foi possível gerar o QR Code."));return()=>{alive=false}},[order.code]);
 return <Modal title="QR Code da encomenda" onClose={onClose}><div className="qr-card">{src?<img src={src} alt={`QR Code ${order.code}`}/>:<p>{error||"Gerando QR Code..."}</p>}<strong>{order.code}</strong><p>{resident?.name||order.residentName||"Morador"}</p><p>{resident?displayUnit(resident.block,resident.apt):order.address}</p>{order.tracking&&<small>Rastreio: {order.tracking}</small>}<button className="primary wide" onClick={async()=>{if(!src)return;try{const blob=await (await fetch(src)).blob();const file=new File([blob],`The-Door-${order.code}.png`,{type:"image/png"});if(navigator.share&&navigator.canShare&&navigator.canShare({files:[file]})){await navigator.share({files:[file],title:`QR Code ${order.code}`,text:`QR Code da encomenda ${order.code}`});return}}catch(e){}const w=window.open("","_blank");if(w){w.document.write(`<title>QR ${order.code}</title><div style="font-family:Arial;text-align:center;padding:24px"><h2>The Door - ${order.code}</h2><img src="${src}" style="width:280px;height:280px"/><p>${resident?.name||order.residentName||"Morador"}</p><p>${resident?displayUnit(resident.block,resident.apt):order.address||""}</p></div>`);w.document.close();w.focus();setTimeout(()=>w.print(),300)}}}>Imprimir QR Code</button><button type="button" className="wide" onClick={async()=>{if(!src)return;const msg=`Olá, ${resident?.name||order.residentName||"morador"}! Segue o QR Code da sua encomenda ${order.code}. Apresente este código na portaria para retirada.`;try{const blob=await (await fetch(src)).blob();const file=new File([blob],`The-Door-${order.code}.png`,{type:"image/png"});if(navigator.share&&navigator.canShare&&navigator.canShare({files:[file]})){await navigator.share({files:[file],title:`QR Code ${order.code}`,text:msg});return}}catch(e){}const a=document.createElement("a");a.href=src;a.download=`The-Door-${order.code}.png`;a.click();const url=whatsappUrl(resident?.phone,msg);if(url)window.open(url,"_blank");else window.open("https://wa.me/?text="+encodeURIComponent(msg),"_blank")}}><Send/> Compartilhar QR Code</button><button type="button" className="wide" onClick={()=>{const msg=`Olá, ${resident?.name||order.residentName||"morador"}! Sua encomenda ${order.code} está disponível para retirada na portaria. Apresente o QR Code da encomenda no atendimento.`;const url=whatsappUrl(resident?.phone,msg);if(url){if(!openWhatsAppChat(resident?.phone,msg))window.open(url,"_blank")}else window.open("https://wa.me/?text="+encodeURIComponent(msg),"_blank")}}><Send/> Enviar aviso pelo WhatsApp</button></div></Modal>
}


const THEO_FAQ=[
 {keys:["registrar encomenda","cadastrar encomenda","nova encomenda","pacote"],title:"Registrar encomenda",answer:"Para registrar uma encomenda, abra Encomendas e use o botão de adicionar. Fotografe a etiqueta, confira os dados identificados e confirme o cadastro. A encomenda ficará vinculada ao morador e ao condomínio."},
 {keys:["retirada","dar baixa","baixar encomenda","entregou"],title:"Dar baixa na retirada",answer:"Localize a encomenda na lista e use a opção de retirada/baixa. Confirme os dados antes de concluir. O registro permanece no histórico."},
 {keys:["morador","cadastrar residente","cadastro de morador"],title:"Cadastrar morador",answer:"Acesse Moradores e escolha a opção de adicionar. Informe nome, bloco, apartamento e os dados de contato disponíveis. Confira a unidade antes de salvar."},
 {keys:["correspondência","carta","documento"],title:"Correspondências",answer:"Acesse Correspondências para registrar cartas e documentos. Vincule ao morador correto e confira a unidade antes de salvar."},
 {keys:["whatsapp","mensagem","avisar morador","notificação"],title:"Avisar o morador",answer:"Abra o registro da encomenda ou correspondência e use a opção de mensagem/WhatsApp. Confira o telefone e o texto antes de enviar."},
 {keys:["histórico","relatório","buscar encomenda","rastreio","nota fiscal"],title:"Histórico e pesquisa",answer:"Use a busca na área de encomendas para localizar por código The Door, rastreio, nota fiscal, morador ou apartamento. Os registros concluídos permanecem no histórico."},
 {keys:["foto","imagem","excluir foto","armazenamento"],title:"Fotos e armazenamento",answer:"As fotos fazem parte do registro do pacote. A política de retenção prevê análise após 30 dias da retirada ou entrega. A exclusão depende da autorização do administrador e não deve apagar o histórico textual."}
];
function normalizeTheoText(value){return String(value||"").toLocaleLowerCase("pt-BR").normalize("NFD").replace(/[\u0300-\u036f]/g,"");}
function getTheoAnswer(message,knowledge=[]){
 const q=normalizeTheoText(message);
 const dynamic=(knowledge||[]).filter(item=>item.active!==false).map(item=>({...item,keys:Array.isArray(item.keywords)?item.keywords:String(item.keywords||"").split(",").map(x=>x.trim()).filter(Boolean)}));
 const all=[...dynamic,...THEO_FAQ];
 const hit=all.find(item=>(item.keys||[]).some(k=>{const key=normalizeTheoText(k);return key.length>2&&q.includes(key)}));
 return hit?{title:hit.title,text:hit.answer}:null;
}
const THEO_TAB_NAMES={home:"Início",pending:"Pendências",orders:"Encomendas",correspondence:"Correspondências",notifications:"Avisos",residents:"Moradores"};

function AppNotificationHub({user,tenantId,pendingDispatchCount=0,onOpenSupport,onOpenDispatch}){
 const [open,setOpen]=useState(false),[tickets,setTickets]=useState([]),[cleanup,setCleanup]=useState(null),[announcements,setAnnouncements]=useState([]);
 useEffect(()=>{
  if(!user?.uid)return;
  const q=query(collection(db,"suporte_tickets"),where("uid","==",user.uid));
  return onSnapshot(q,snap=>setTickets(snap.docs.map(d=>({id:d.id,...d.data()}))),()=>{});
 },[user?.uid]);
 useEffect(()=>{
  if(!tenantId)return;
  const ref=doc(db,"condominios",tenantId,"fotos_limpeza","solicitacao_atual");
  return onSnapshot(ref,snap=>setCleanup(snap.exists()?snap.data():null),()=>setCleanup(null));
 },[tenantId]);
 useEffect(()=>{
  if(!tenantId)return;
  const q=query(collection(db,"condominios",tenantId,"avisos"),where("active","==",true));
  return onSnapshot(q,snap=>setAnnouncements(snap.docs.map(d=>({id:d.id,...d.data()}))),()=>setAnnouncements([]));
 },[tenantId]);
 const openTickets=tickets.filter(t=>t.status==="open").length;
 const answeredTickets=tickets.filter(t=>t.status==="answered").length;
 const photoPending=cleanup&&["pending","approved","processing"].includes(cleanup.status)?1:0;
 const count=Number(pendingDispatchCount||0)+openTickets+answeredTickets+photoPending+announcements.length;
 return <div className="door-notification-hub">
  <button className="door-notification-launcher" onClick={()=>setOpen(v=>!v)} aria-label="Abrir central de notificações"><span className="door-notification-icon">♧</span><span>Central</span>{count>0&&<i>{count>99?"99+":count}</i>}</button>
  {open&&<section className="door-notification-panel">
   <header><div><b>Central de notificações</b><small>Todos os avisos do seu The Door</small></div><button onClick={()=>setOpen(false)}>×</button></header>
   <div className="door-notification-items">
    <article><span className="door-notification-symbol">📦</span><div><b>Avisos de encomendas e cartas</b><small>{pendingDispatchCount} aviso(s) aguardando envio ao morador.</small><button onClick={()=>{setOpen(false);onOpenDispatch?.()}}>Ver avisos</button></div><strong>{pendingDispatchCount}</strong></article>
    <article><span className="door-notification-symbol">💬</span><div><b>Suporte Theo</b><small>{openTickets} chamado(s) aguardando o moderador · {answeredTickets} resposta(s) recebida(s).</small><button onClick={()=>{setOpen(false);onOpenSupport?.()}}>Abrir conversa com Theo</button></div><strong>{openTickets+answeredTickets}</strong></article>
    {photoPending>0&&<article><span className="door-notification-symbol">🖼️</span><div><b>Revisão de fotos</b><small>{cleanup.count||0} foto(s) aguardando autorização do administrador.</small></div><strong>{cleanup.count||0}</strong></article>}
    {announcements.map(a=><article key={a.id}><span className="door-notification-symbol">📢</span><div><b>{a.title||"Aviso administrativo"}</b><small>{a.message||""}</small></div><strong>!</strong></article>)}
    {count===0&&<div className="door-notification-empty">Você está em dia! Não há avisos pendentes.</div>}
   </div>
   <footer>As notificações são atualizadas automaticamente pelo Firestore.</footer>
  </section>}
 </div>;
}
function TheoSupport({user,tenantId,tenantName,currentTab="home"}){
 const [open,setOpen]=useState(false),[draft,setDraft]=useState(""),[messages,setMessages]=useState([{from:"theo",text:"Olá! Sou o Theo, assistente virtual do The Door. Em que posso ajudar?"}]),[busy,setBusy]=useState(false),[tickets,setTickets]=useState([]),[knowledge,setKnowledge]=useState([]);
 useEffect(()=>{
  if(!user?.uid)return;
  const q=query(collection(db,"suporte_tickets"),where("uid","==",user.uid));
  return onSnapshot(q,snap=>setTickets(snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.seconds||0)-(a.createdAt?.seconds||0))),()=>{});
 },[user?.uid]);
 useEffect(()=>{
  const activeQuery=query(collection(db,"theo_knowledge"),where("active","==",true));
  return onSnapshot(activeQuery,snap=>setKnowledge(snap.docs.map(d=>({id:d.id,...d.data()}))),()=>setKnowledge([]));
 },[]);
 useEffect(()=>{
  const latest=tickets.find(t=>t.status==="answered"&&t.response&&!messages.some(m=>m.from==="moderator"&&m.ticketId===t.id));
  if(latest)setMessages(m=>[...m,{from:"theo",text:"Recebi uma resposta do moderador do The Door:",ticketId:latest.id},{from:"moderator",text:latest.response,ticketId:latest.id}]);
 },[tickets,messages]);
 async function send(textOverride){
  const text=String(textOverride??draft).trim();if(!text||busy)return;
  setMessages(m=>[...m,{from:"user",text}]);setDraft("");
  const answer=getTheoAnswer(text,knowledge);
  if(answer){
   const context=THEO_TAB_NAMES[currentTab]||"The Door";
   const contextual=/\b(aqui|nessa tela|nesta tela|onde estou)\b/i.test(text)?` Você está na seção ${context}.`:"";
   setMessages(m=>[...m,{from:"theo",text:answer.text+contextual}]);return;
  }
  setBusy(true);
  try{
   if(!tenantId)throw new Error("Condomínio não identificado");
   const ref=await addDoc(collection(db,"suporte_tickets"),{uid:user.uid,userName:user.displayName||user.email||"Usuário",userEmail:user.email||"",condominioId:tenantId,condominioNome:tenantName||"Condomínio",question:text,status:"open",createdAt:serverTimestamp(),updatedAt:serverTimestamp(),source:"theo"});
   setMessages(m=>[...m,{from:"theo",text:"Não encontrei uma orientação segura para essa dúvida. Encaminhei sua mensagem ao moderador do The Door. Você receberá a resposta aqui neste chat.",ticketId:ref.id}]);
  }catch(e){setMessages(m=>[...m,{from:"theo",text:"Não consegui encaminhar agora. Verifique sua conexão e tente novamente. Se persistir, avise o administrador do condomínio."}]);}
  finally{setBusy(false);}
 }
 const pending=tickets.filter(t=>t.status==="open").length;
 return <div className="theo-support-root">
  {open&&<section className="theo-chat" aria-label="Suporte Theo">
   <header className="theo-chat-head"><img className="theo-avatar-img" src="/The-Door/theo-avatar.jpg" alt="Theo, assistente virtual"/><div><b>Suporte The Door</b><small>Theo · Assistente virtual</small></div><button onClick={()=>setOpen(false)} aria-label="Fechar suporte">×</button></header>
   <div className="theo-chat-body">
    {messages.map((m,i)=><div key={i} className={"theo-message "+m.from}>{m.text}</div>)}
    <div className="theo-faq-shortcuts">{["Como registrar encomenda?","Como dar baixa?","Como cadastrar morador?","Como avisar pelo WhatsApp?"].map(x=><button key={x} onClick={()=>send(x)}>{x}</button>)}</div>
    {pending>0&&<small className="theo-ticket-status">{pending} dúvida(s) aguardando atendimento do moderador.</small>}
   </div>
   <form className="theo-chat-compose" onSubmit={e=>{e.preventDefault();send();}}><input value={draft} onChange={e=>setDraft(e.target.value)} placeholder="Digite sua dúvida..." aria-label="Digite sua dúvida"/><button disabled={busy||!draft.trim()}>{busy?"…":"➤"}</button></form>
  </section>}
  <button className="theo-launcher" onClick={()=>setOpen(v=>!v)} aria-label="Abrir suporte Theo"><img className="theo-launcher-avatar-img" src="/The-Door/theo-avatar.jpg" alt=""/><span>Suporte</span></button>
 </div>;
}
function OwnerSupportInbox({user}){
 const [tickets,setTickets]=useState([]),[selected,setSelected]=useState(null),[reply,setReply]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");
 useEffect(()=>onSnapshot(collection(db,"suporte_tickets"),snap=>setTickets(snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(b.createdAt?.seconds||0)-(a.createdAt?.seconds||0))),e=>setError("Não foi possível carregar os chamados de suporte. ("+(e.code||"erro")+")")),[]);
 const open=tickets.filter(t=>t.status==="open"),answered=tickets.filter(t=>t.status==="answered");
 async function answer(){if(!selected||!reply.trim())return;setBusy(true);try{await updateDoc(doc(db,"suporte_tickets",selected.id),{response:reply.trim(),status:"answered",answeredAt:serverTimestamp(),answeredBy:user.email||user.uid,updatedAt:serverTimestamp()});setSelected(null);setReply("");}catch(e){setError("Falha ao enviar resposta. ("+(e.code||"erro")+")")}finally{setBusy(false)}}
 async function closeTicket(t){try{await updateDoc(doc(db,"suporte_tickets",t.id),{status:"closed",closedAt:serverTimestamp(),updatedAt:serverTimestamp()});if(selected?.id===t.id)setSelected(null)}catch(e){setError("Não foi possível encerrar o chamado.")}}
 return <section className="owner-support card">
  <div className="owner-support-hero">
   <div className="owner-support-brand"><img src="/The-Door/theo-avatar.jpg" alt="Theo, assistente virtual"/><div><span className="eyebrow">ATENDIMENTO AOS USUÁRIOS</span><h2>Central de suporte</h2><p>O Theo está pronto para ajudar. Quando precisar de você, a mensagem chega aqui.</p></div></div>
   <div className="owner-support-count">{open.length}<small>novas</small></div>
  </div>
  {open.length>0?<div className="owner-support-alert"><span className="owner-support-alert-icon">✉</span><div><b>Mensagem recebida!</b><span>{open.length} dúvida(s) aguardando sua resposta.</span></div><span className="owner-support-pulse"/></div>:<div className="owner-support-empty"><span className="owner-support-empty-icon">✓</span><div><b>Tudo em dia!</b><span>Quando um usuário precisar de ajuda, a mensagem aparecerá aqui.</span></div></div>}
  <div className="owner-support-metrics"><div><b>{open.length}</b><span>Aguardando resposta</span></div><div><b>{answered.length}</b><span>Respondidos</span></div><div><b>{tickets.filter(t=>t.status==="closed").length}</b><span>Encerrados</span></div></div>
  {error&&<p className="admin-error">{error}</p>}
  <div className="owner-support-list"><div className="owner-support-list-head"><b>Caixa de entrada</b><small>{tickets.length} atendimento(s)</small></div>{tickets.length===0?<small>Nenhuma dúvida recebida até o momento.</small>:tickets.map(t=><article key={t.id} className="owner-support-ticket"><div><b>{t.question||"Dúvida sem texto"}</b><small>{t.userName||t.userEmail||"Usuário"} · {t.condominioNome||t.condominioId||"Condomínio"} · {t.createdAt?.toDate?t.createdAt.toDate().toLocaleString("pt-BR"):"agora"}</small><span className={"support-status "+t.status}>{t.status==="open"?"Aguardando resposta":t.status==="answered"?"Respondido":"Encerrado"}</span></div><div className="owner-support-actions"><button onClick={()=>{setSelected(t);setReply(t.response||"")}}>Abrir</button>{t.status!=="closed"&&<button onClick={()=>closeTicket(t)}>Encerrar</button>}</div></article>)}</div>
  {selected&&<div className="support-reply-panel"><b>Responder: {selected.userName||selected.userEmail}</b><p>{selected.question}</p><textarea rows="4" value={reply} onChange={e=>setReply(e.target.value)} placeholder="Digite sua orientação para o usuário..."/><div><button onClick={()=>setSelected(null)}>Cancelar</button><button className="primary" disabled={busy||!reply.trim()} onClick={answer}>{busy?"Enviando...":"Enviar resposta"}</button></div></div>}
  <small className="owner-support-foot">{answered.length} respondido(s) · {tickets.filter(t=>t.status==="closed").length} encerrado(s)</small>
 </section>;
}
function TheoKnowledgeAdmin(){
 const [items,setItems]=useState([]),[title,setTitle]=useState(""),[keywords,setKeywords]=useState(""),[answer,setAnswer]=useState(""),[editing,setEditing]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[success,setSuccess]=useState("");
 useEffect(()=>onSnapshot(collection(db,"theo_knowledge"),snap=>setItems(snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>String(a.title||"").localeCompare(String(b.title||""),"pt-BR"))),e=>setError("Não foi possível carregar a base do Theo. ("+(e.code||"erro")+")")),[]);
 function reset(){setTitle("");setKeywords("");setAnswer("");setEditing(null)}
 function edit(item){setEditing(item.id);setTitle(item.title||"");setKeywords(Array.isArray(item.keywords)?item.keywords.join(", "):String(item.keywords||""));setAnswer(item.answer||"");setSuccess("")}
 async function save(e){e.preventDefault();if(!title.trim()||!keywords.trim()||!answer.trim())return;setBusy(true);setError("");setSuccess("");try{const payload={title:title.trim(),keywords:keywords.split(",").map(x=>x.trim()).filter(Boolean),answer:answer.trim(),active:true,updatedAt:serverTimestamp()};if(editing)await updateDoc(doc(db,"theo_knowledge",editing),payload);else await addDoc(collection(db,"theo_knowledge"),{...payload,createdAt:serverTimestamp()});setSuccess(editing?"Orientação atualizada.":"Nova orientação publicada para o Theo.");reset()}catch(e){setError("Não foi possível salvar. Confira as regras do Firestore. ("+(e.code||"erro")+")")}finally{setBusy(false)}}
 async function seedDefaults(){if(items.length){setError("A base já possui orientações. Adicione novas respostas manualmente para evitar duplicidade.");return}setBusy(true);setError("");try{await Promise.all(THEO_FAQ.map(item=>addDoc(collection(db,"theo_knowledge"),{title:item.title,keywords:item.keys,answer:item.answer,active:true,createdAt:serverTimestamp(),updatedAt:serverTimestamp(),source:"starter"})));setSuccess("Respostas iniciais adicionadas. Agora você pode editar cada orientação.")}catch(e){setError("Não foi possível adicionar as orientações iniciais. ("+(e.code||"erro")+")")}finally{setBusy(false)}}
 async function toggle(item){try{await updateDoc(doc(db,"theo_knowledge",item.id),{active:item.active===false,updatedAt:serverTimestamp()})}catch(e){setError("Não foi possível alterar a publicação.")}}
 async function remove(item){if(!window.confirm("Excluir esta orientação da base do Theo?"))return;try{await deleteDoc(doc(db,"theo_knowledge",item.id));if(editing===item.id)reset()}catch(e){setError("Não foi possível excluir a orientação.")}}
 return <section className="theo-knowledge card">
  <div className="theo-knowledge-head"><div><span className="eyebrow">INTELIGÊNCIA DO THEO</span><h2>Base de conhecimento</h2><p>Cadastre orientações oficiais. O Theo usará as respostas ativas e encaminhará o que não reconhecer.</p></div><div className="theo-knowledge-count"><b>{items.filter(x=>x.active!==false).length}</b><small>ativas</small></div></div>
  {error&&<p className="admin-error">{error}</p>}{success&&<p className="theo-knowledge-success">{success}</p>}
  {items.length===0&&<button type="button" className="theo-knowledge-seed" disabled={busy} onClick={seedDefaults}>Adicionar respostas iniciais do Theo</button>}
  <form className="theo-knowledge-form" onSubmit={save}><b>{editing?"Editar orientação":"Adicionar orientação"}</b><label>Título<input value={title} onChange={e=>setTitle(e.target.value)} placeholder="Ex.: Como cadastrar uma encomenda" required/></label><label>Palavras-chave<input value={keywords} onChange={e=>setKeywords(e.target.value)} placeholder="encomenda, pacote, cadastrar pacote" required/><small>Separe por vírgulas. Use expressões que o usuário provavelmente escreverá.</small></label><label>Resposta oficial<textarea rows="4" value={answer} onChange={e=>setAnswer(e.target.value)} placeholder="Explique o procedimento de forma simples e objetiva..." required/></label><div className="theo-knowledge-form-actions"><button type="button" onClick={reset}>Limpar</button><button className="primary" disabled={busy||!title.trim()||!keywords.trim()||!answer.trim()}>{busy?"Salvando...":editing?"Salvar alterações":"Publicar orientação"}</button></div></form>
  <div className="theo-knowledge-list"><div className="theo-knowledge-list-head"><b>Orientações cadastradas</b><small>{items.length} registro(s)</small></div>{items.length===0?<p>Nenhuma orientação cadastrada. As respostas iniciais do Theo continuam funcionando.</p>:items.map(item=><article key={item.id}><div><b>{item.title}</b><small>{(item.keywords||[]).join(" · ")}</small><p>{item.answer}</p><span className={item.active===false?"inactive":"active"}>{item.active===false?"Desativada":"Publicada"}</span></div><div className="theo-knowledge-actions"><button onClick={()=>edit(item)}>Editar</button><button onClick={()=>toggle(item)}>{item.active===false?"Ativar":"Desativar"}</button><button onClick={()=>remove(item)}>Excluir</button></div></article>)}</div>
 </section>;
}
function OwnerAdmin({user,onLogout}){
 const [condos,setCondos]=useState([]),[logs,setLogs]=useState([]),[users,setUsers]=useState([]);
 const [loading,setLoading]=useState(true),[error,setError]=useState(""),[editing,setEditing]=useState(null),[filter,setFilter]=useState("");
 const blank={nome:"",responsavel:"",email:"",telefone:"",endereco:"",status:"ativo",valor:"",periodo:"mensal",inicio:new Date().toISOString().slice(0,10),vencimento:"",teste:false,diasTeste:"",observacoes:""};
 const [form,setForm]=useState(blank);
 async function load(){
  setLoading(true);setError("");
  try{
   const [c,u,l]=await Promise.all([
    getDocs(collection(db,"condominios")),
    getDocs(collection(db,"usuarios")),
    getDocs(query(collection(db,"admin_logs"),orderBy("createdAt","desc"),limit(20)))
   ]);
   setCondos(c.docs.map(x=>({id:x.id,...x.data()})));
   setUsers(u.docs.map(x=>({id:x.id,...x.data()})));
   setLogs(l.docs.map(x=>({id:x.id,...x.data()})));
  }catch(e){setError("Não foi possível carregar a central. Confira as regras do Firestore. ("+(e.code||"erro")+")");}
  finally{setLoading(false)}
 }
 useEffect(()=>{load()},[]);
 async function audit(acao,condominioId,detalhe){
  await addDoc(collection(db,"admin_logs"),{acao,condominioId:condominioId||"",detalhe,autor:user.email||user.uid,autorUid:user.uid,createdAt:serverTimestamp()});
 }
 function openNew(){setEditing("new");setForm(blank)}
 function openEdit(c){setEditing(c.id);setForm({...blank,nome:c.nome||"",responsavel:c.responsavel||"",email:c.email||"",telefone:c.telefone||"",endereco:c.endereco||"",status:c.status||"ativo",valor:c.licenca?.valor??"",periodo:c.licenca?.periodo||"mensal",inicio:c.licenca?.inicio||"",vencimento:c.licenca?.vencimento||"",teste:!!c.licenca?.teste,diasTeste:c.licenca?.diasTeste||"",observacoes:c.observacoes||""})}
 async function save(e){
  e.preventDefault();
  if(!form.nome.trim()){setError("Informe o nome do condomínio.");return}
  const email=normalizeEmail(form.email);
  if(!email){setError("Informe o e-mail do responsável para liberar o acesso ao The Door.");return}
  const payload={nome:form.nome.trim(),responsavel:form.responsavel.trim(),email,telefone:form.telefone.trim(),endereco:form.endereco.trim(),status:form.status,observacoes:form.observacoes.trim(),licenca:{valor:Number(form.valor||0),periodo:form.periodo,inicio:form.inicio||"",vencimento:form.vencimento||"",teste:form.teste,diasTeste:Number(form.diasTeste||0),status:form.status==="suspenso"?"suspensa":(form.teste?"em_teste":(form.vencimento&&form.vencimento<new Date().toISOString().slice(0,10)?"expirada":"ativa"))},updatedAt:serverTimestamp()};
  try{
   let condoId=editing;
   if(editing==="new"){const ref=await addDoc(collection(db,"condominios"),{...payload,criadoPor:user.uid,createdAt:serverTimestamp()});condoId=ref.id;await audit("condominio_criado",ref.id,`Cadastro de ${payload.nome}`)}
   else {await updateDoc(doc(db,"condominios",editing),payload);await audit("condominio_atualizado",editing,`Atualização de ${payload.nome}`)}
   // Convite de acesso: a responsável cria a própria senha no primeiro acesso.
   await setDoc(doc(db,"convites",email),{email,nome:form.responsavel.trim(),condominioId:condoId,role:"admin",status:"pending",createdBy:user.uid,createdAt:serverTimestamp(),updatedAt:serverTimestamp()},{merge:true});
   await audit("convite_criado",condoId,`Acesso de ${email} vinculado ao condomínio`);
   setEditing(null);await load();
   setError("");
  }catch(e){setError("Falha ao salvar. Verifique as regras do Firestore. ("+(e.code||"erro")+")")}
 }
 async function changeStatus(c,status){
  try{const licenseStatus=status==="suspenso"?"suspensa":(c.licenca?.vencimento&&c.licenca.vencimento<today?"expirada":(c.licenca?.teste?"em_teste":"ativa"));
  await updateDoc(doc(db,"condominios",c.id),{status, "licenca.status":licenseStatus,updatedAt:serverTimestamp()});await audit(status==="suspenso"?"licenca_suspensa":"licenca_reativada",c.id,`${c.nome}: ${status}`);await load()}
  catch(e){setError("Não foi possível alterar o status. ("+(e.code||"erro")+")")}
 }
 const today=new Date().toISOString().slice(0,10);
 const active=condos.filter(c=>c.status==="ativo"&&(!c.licenca?.vencimento||c.licenca.vencimento>=today)).length;
 const expired=condos.filter(c=>c.licenca?.vencimento&&c.licenca.vencimento<today).length;
 const due=condos.filter(c=>c.licenca?.vencimento&&c.licenca.vencimento>=today&&c.licenca.vencimento<=new Date(Date.now()+30*86400000).toISOString().slice(0,10)).length;
 const shown=condos.filter(c=>matchesSearch(`${c.nome||""} ${c.responsavel||""} ${c.email||""}`,filter));
 return <div className="app admin-app">
  <header><div className="brand"><img className="brand-logo" src={brandIcon} alt="Logo The Door"/><div><b>THE DOOR · ADMIN</b><small>Painel do proprietário</small></div></div><div className="header-actions"><span className="user-email">{user.email||"Proprietário"}</span><button onClick={onLogout}><LogOut/> Sair</button></div></header>
  <main>
   <div className="hero"><div><span className="eyebrow">CENTRAL DA PLATAFORMA</span><h1>Administração The Door</h1><p>Gerencie condomínios, licenças e cobranças em um só lugar.</p></div><div className="hero-buttons"><button onClick={load}><RefreshCw/> Atualizar</button><button className="primary" onClick={openNew}><Plus/> Novo condomínio</button></div></div>
   {error&&<p className="admin-error">{error}</p>}
   <OwnerSupportInbox user={user}/>
   <TheoKnowledgeAdmin/> 
   <section className="admin-overview">
    <div className="admin-section-head"><div><span className="eyebrow">VISÃO GERAL</span><h2>Operação da plataforma</h2><p>Acompanhe condomínios, licenças, acessos e receita em um único painel.</p></div></div>
    <div className="stats admin-stats">
     <Stat icon={<Building2/>} label="Condomínios cadastrados" value={condos.length}/>
     <Stat icon={<ShieldCheck/>} label="Licenças ativas" value={active}/>
     <Stat icon={<CalendarDays/>} label="Vencem em até 30 dias" value={due}/>
     <Stat icon={<Clock/>} label="Licenças vencidas" value={expired}/>
     <Stat icon={<Users/>} label="Usuários vinculados" value={users.length}/>
     <Stat icon={<Wallet/>} label="Receita mensal cadastrada" value={"R$ "+condos.filter(c=>c.status==="ativo").reduce((a,c)=>a+Number(c.licenca?.valor||0),0).toLocaleString("pt-BR",{minimumFractionDigits:2})}/>
    </div>
   </section>
   <SectionTitle icon={<Building2/>} title="Condomínios e licenças"/>
   <div className="toolbar admin-toolbar"><div className="search"><Search/><input value={filter} onChange={e=>setFilter(e.target.value)} placeholder="Buscar condomínio, responsável ou e-mail..."/></div><button className="primary" onClick={openNew}><Plus/> Novo condomínio</button></div>
   {!loading&&<div className="admin-list-meta"><span>{shown.length} condomínio(s) exibido(s)</span><span>{active} ativo(s) · {expired} vencido(s)</span></div>}
   {loading?<div className="empty">Carregando dados administrativos...</div>:shown.length===0?<div className="empty">Nenhum condomínio cadastrado.</div>:<div className="cards admin-condo-list">{shown.map(c=><div className="card admin-condo" key={c.id}>
    <div className="admin-condo-top"><div><b>{c.nome||"Condomínio sem nome"}</b><small>{c.responsavel||"Responsável não informado"} · {c.endereco||"Endereço não informado"}</small></div><span className={"badge "+(c.status==="ativo"?"done":"")}>{c.status||"sem status"}</span></div>
    <div className="admin-meta"><span>Valor: <b>R$ {Number(c.licenca?.valor||0).toLocaleString("pt-BR",{minimumFractionDigits:2})}</b></span><span>Cobrança: <b>{c.licenca?.periodo||"não definida"}</b></span><span>Vencimento: <b>{c.licenca?.vencimento?new Date(c.licenca.vencimento+"T12:00:00").toLocaleDateString("pt-BR"):"não definido"}</b></span><span>Teste: <b>{c.licenca?.teste?"Sim":"Não"}</b></span></div>
    <div className="admin-actions"><button onClick={()=>openEdit(c)}><Pencil/> Editar / licença</button>{c.status==="suspenso"?<button className="primary" onClick={()=>changeStatus(c,"ativo")}>Reativar</button>:<button className="danger-action" onClick={()=>changeStatus(c,"suspenso")}>Suspender acesso</button>}</div>
   </div>)}</div>}
   <SectionTitle icon={<Users/>} title="Acessos dos condomínios"/>
   <div className="card"><small>Acompanhe os acessos vinculados a cada condomínio. Novos administradores recebem convite e concluem o próprio cadastro de acesso.</small>
    {users.slice(0,12).map(u=><div className="admin-user-row" key={u.id}><b>{u.nome||u.email||u.id}</b><small>{u.email||u.id} · {u.role||"usuário"} · {u.status||"sem status"} · Condomínio: {u.condominioId||"—"}</small></div>)}
   </div>
   <SectionTitle icon={<History/>} title="Registro de atividades administrativas"/>
   <div className="card">{logs.length===0?<small>Nenhuma atividade registrada ainda.</small>:logs.map(l=><div className="admin-user-row" key={l.id}><b>{String(l.acao||"Atividade").replaceAll("_"," ")}</b><small>{l.detalhe||""} · {l.autor||""} · {l.createdAt?.toDate?l.createdAt.toDate().toLocaleString("pt-BR"):"agora"}</small></div>)}</div>
  </main>
  {editing!==null&&<div className="overlay"><form className="modal admin-form" onSubmit={save}><div className="modalhead"><h3>{editing==="new"?"Cadastrar condomínio":"Editar condomínio e licença"}</h3><button type="button" onClick={()=>setEditing(null)}>×</button></div>
   <div className="form">
    <label>Nome do condomínio<input required value={form.nome} onChange={e=>setForm({...form,nome:e.target.value})}/></label>
    <label>Responsável / síndico<input value={form.responsavel} onChange={e=>setForm({...form,responsavel:e.target.value})}/></label>
    <label>E-mail de contato<input type="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})}/></label>
    <label>Telefone<input value={form.telefone} onChange={e=>setForm({...form,telefone:e.target.value})}/></label>
    <label>Endereço<input value={form.endereco} onChange={e=>setForm({...form,endereco:e.target.value})}/></label>
    <div className="admin-form-grid"><label>Valor negociado (R$)<input type="number" min="0" step="0.01" value={form.valor} onChange={e=>setForm({...form,valor:e.target.value})}/></label><label>Periodicidade<select value={form.periodo} onChange={e=>setForm({...form,periodo:e.target.value})}><option value="mensal">Mensal</option><option value="trimestral">Trimestral</option><option value="semestral">Semestral</option><option value="anual">Anual</option><option value="personalizado">Personalizado</option></select></label></div>
    <div className="admin-form-grid"><label>Início da licença<input type="date" value={form.inicio} onChange={e=>setForm({...form,inicio:e.target.value})}/></label><label>Vencimento<input type="date" value={form.vencimento} onChange={e=>setForm({...form,vencimento:e.target.value})}/></label></div>
    <label className="admin-check"><input type="checkbox" checked={form.teste} onChange={e=>setForm({...form,teste:e.target.checked})}/> Ativar período de teste</label>
    {form.teste&&<label>Duração do teste (dias)<input type="number" min="1" value={form.diasTeste} onChange={e=>setForm({...form,diasTeste:e.target.value})}/></label>}
    <label>Status do condomínio<select value={form.status} onChange={e=>setForm({...form,status:e.target.value})}><option value="ativo">Ativo</option><option value="suspenso">Suspenso</option><option value="inativo">Inativo</option></select></label>
    <label>Observações<textarea value={form.observacoes} onChange={e=>setForm({...form,observacoes:e.target.value})}/></label>
    <button className="primary wide" type="submit">Salvar condomínio e licença</button>
   </div>
  </form></div>}
 </div>
}

function App(){
 const [user,setUser]=useState(null); const [checking,setChecking]=useState(true); const [profile,setProfile]=useState(null); const [profileLoading,setProfileLoading]=useState(false);
 useEffect(()=>onAuthStateChanged(auth,u=>{setUser(u);setChecking(false);setProfile(null)}),[]);
 useEffect(()=>{let live=true;if(!user){setProfile(null);return}setProfileLoading(true);getDoc(doc(db,"usuarios",user.uid)).then(s=>{if(live)setProfile(s.exists()?s.data():null)}).catch(()=>{if(live)setProfile(null)}).finally(()=>{if(live)setProfileLoading(false)});return()=>{live=false}},[user?.uid]);
 if(checking|| (user&&profileLoading)) return <div className="auth-screen"><div className="auth-card"><img src={brandIcon} alt="The Door"/><h1>The Door</h1><p>Verificando sua sessão...</p></div></div>;
 if(!user) return <LoginScreen/>;
 if(profile?.role==="owner"&&profile?.status==="active")return <OwnerAdmin user={user} onLogout={()=>signOut(auth)}/>;
 return <AppContent user={user} onLogout={()=>signOut(auth)}/>;
}
function LoginScreen(){
 const [mode,setMode]=useState("login"); const [email,setEmail]=useState(""); const [password,setPassword]=useState(""); const [busy,setBusy]=useState(false); const [error,setError]=useState(""); const [embedded,setEmbedded]=useState(false);
 useEffect(()=>{
  const ua=navigator.userAgent||"";
  const inApp=/(WhatsApp|FBAN|FBAV|Instagram|Messenger|Line\/|TikTok|GSA\/)/i.test(ua);
  const ios=/(iPhone|iPad|iPod)/i.test(ua);
  setEmbedded(inApp && ios);
 },[]);
 async function run(action){setBusy(true);setError("");try{await action()}catch(e){const map={"auth/invalid-credential":"E-mail ou senha incorretos.","auth/user-not-found":"Conta não encontrada.","auth/wrong-password":"E-mail ou senha incorretos.","auth/email-already-in-use":"Este e-mail já possui cadastro.","auth/weak-password":"A senha deve ter pelo menos 6 caracteres.","auth/popup-closed-by-user":"A janela de login foi fechada.","auth/popup-blocked":"O navegador bloqueou a janela de login. Abra o The Door no Safari ou Chrome e tente novamente.","auth/web-storage-unsupported":"O navegador não permitiu o armazenamento necessário para o login. Abra o The Door no Safari ou Chrome.","auth/unauthorized-domain":"Este domínio não está autorizado no Firebase.","auth/operation-not-allowed":"Ative este método de login no Firebase Authentication.","invite-required":"Este e-mail ainda não foi liberado pelo administrador do The Door. Peça o convite ao proprietário.","invite-invalid":"Este convite não está mais válido. Peça um novo convite ao proprietário."};setError(map[e.code]||`Não foi possível entrar. (${e.code||"erro"})`)}finally{setBusy(false)}}
 function openExternal(){
  try{window.open(window.location.href,"_blank","noopener,noreferrer");}catch{}
  setError("Se esta tela continuar no WhatsApp, toque em ⋯ e escolha “Abrir no navegador” ou copie o endereço e abra no Safari.");
 }
 return <div className="auth-screen"><div className="auth-card"><img src={brandIcon} alt="Logo The Door"/><div className="auth-eyebrow">LOGÍSTICA DE ENCOMENDAS</div><h1>Bem-vindo ao The Door</h1><p className="auth-subtitle">Entre para acessar a gestão de encomendas do seu condomínio.</p>{embedded&&<div className="auth-browser-warning" role="alert"><strong>Abra o The Door no Safari</strong><span>O navegador do WhatsApp pode bloquear o login do Google. Toque em <b>⋯</b> e escolha <b>“Abrir no navegador”</b>.</span><button type="button" className="secondary wide" onClick={openExternal}>Tentar abrir no navegador</button></div>}<button className="google-button" disabled={busy||embedded} onClick={()=>run(async()=>{const result=await signInWithPopup(auth,new GoogleAuthProvider());const provisioned=await provisionInvitedUser(result.user);if(!provisioned){await signOut(auth);const err=new Error("invite-required");err.code="invite-required";throw err}})}><span className="google-g">G</span> Continuar com Google</button><div className="auth-separator"><span>ou use seu e-mail</span></div><form className="auth-form" onSubmit={e=>{e.preventDefault();run(async()=>{if(mode!=="register"){await signInWithEmailAndPassword(auth,normalizeEmail(email),password);return}const credential=await createUserWithEmailAndPassword(auth,normalizeEmail(email),password);const provisioned=await provisionInvitedUser(credential.user);if(!provisioned){await credential.user.delete();const err=new Error("invite-required");err.code="invite-required";throw err}})}}><label>E-mail<input type="email" autoComplete="email" value={email} onChange={e=>setEmail(e.target.value)} required placeholder="voce@exemplo.com"/></label><label>Senha<input type="password" autoComplete={mode==="register"?"new-password":"current-password"} value={password} onChange={e=>setPassword(e.target.value)} required minLength={6} placeholder="Mínimo de 6 caracteres"/></label>{error&&<p className="auth-error" role="alert">{error}</p>}<button className="primary wide" disabled={busy}>{busy?"Aguarde...":mode==="register"?"Criar conta":"Entrar"}</button></form><button className="auth-switch" onClick={()=>{setMode(mode==="register"?"login":"register");setError("")}}>{mode==="register"?"Já tem uma conta? Entrar":"Primeiro acesso? Criar conta com e-mail"}</button><p className="auth-footnote">Os dados do condomínio são sincronizados pela nuvem. O acesso precisa ser liberado pelo administrador do The Door.</p></div></div>
}
createRoot(document.getElementById("root")).render(<App/>);
