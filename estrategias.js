import {patrones} from "./patrones.js";
// Las estrategias del bot y su comprobación con datos históricos.
export const NOMBRES=["Patrones de velas","Soporte/Resistencia","Medias EMA 9/21","Bollinger + RSI"];
export const PLAZOS=[1,2,5];
const media=a=>a.reduce((s,x)=>s+x,0)/a.length;
const ema=(a,n)=>{const k=2/(n+1),r=[a[0]];for(let i=1;i<a.length;i++)r.push(a[i]*k+r[i-1]*(1-k));return r};
function rsi(c,n){let g=0,p=0;for(let i=c.length-n;i<c.length;i++){const d=c[i]-c[i-1];d>0?g+=d:p-=d}return g+p?100*g/(g+p):50}
// Niveles de 15 min: giros ya confirmados de las últimas 12 horas, tocados al menos dos veces.
export function niveles15(v){
const b=[];
for(const x of v){const t=Math.floor(x.timestamp/900000),u=b.at(-1);
if(u&&u.t===t){u.high=Math.max(u.high,x.high);u.low=Math.min(u.low,x.low)}else b.push({t,high:x.high,low:x.low})}
return momento=>{
const q=Math.floor(momento/900000);let j=0,h=b.length;while(j<h){const m=(j+h)>>1;b[m].t<q?j=m+1:h=m}
const w=b.slice(Math.max(0,j-48),j);if(w.length<10)return null;
const tol=media(w.map(x=>x.high-x.low))*0.25;
const giros=(k,gana)=>w.filter((x,i)=>i>=2&&i<w.length-2&&[-2,-1,1,2].every(d=>gana(x[k],w[i+d][k]))).map(x=>x[k]);
const dobles=l=>l.filter((x,i)=>l.some((y,n)=>n!==i&&Math.abs(x-y)<=tol));
return {tol,soportes:dobles(giros("low",(a,c)=>a<=c)),resistencias:dobles(giros("high",(a,c)=>a>=c))};
};}
// v: al menos 150 velas de 1 min seguidas; z: niveles de 15 min. Devuelve {estrategia:{d,why}}.
export function analiza(v,z){
const c=v.map(x=>x.close),u=v.at(-1),cuerpo=Math.abs(u.close-u.open),r={};
const pon=(n,sube,baja,si,no)=>r[n]={d:sube?"UP":baja?"DOWN":"NEUTRAL",why:sube||baja?si:no};
// Patrones: gana la dirección con más patrones presentes en la última vela.
const hay=Object.entries(patrones(v.slice(-13))),sube=hay.filter(x=>x[1]==="UP").length,baja=hay.length-sube;
pon(NOMBRES[0],sube>baja,baja>sube,"Detectado: "+hay.map(x=>x[0]+(x[1]==="UP"?" ▲":" ▼")).join(", "),hay.length?"Patrones que se contradicen":"Ningún patrón en la última vela");
let s=false,b=false;
if(z&&cuerpo>0){
const abajo=Math.min(u.open,u.close)-u.low,arriba=u.high-Math.max(u.open,u.close);
s=abajo>=2*cuerpo&&abajo>arriba&&z.soportes.some(l=>u.low<=l+z.tol&&u.close>l);
b=arriba>=2*cuerpo&&arriba>abajo&&z.resistencias.some(l=>u.high>=l-z.tol&&u.close<l);
}
pon(NOMBRES[1],s,b,"Vela de rechazo en una zona de 15 min","Sin rechazo en zona clave");
const e9=ema(c,9),e21=ema(c,21),atr=media(v.slice(-14).map(x=>x.high-x.low)),dif=i=>e9.at(i)-e21.at(i);
const cruce=signo=>[...Array(15).keys()].some(i=>signo*dif(-i-2)<=0&&signo*dif(-i-1)>0);
pon(NOMBRES[2],dif(-1)>0.2*atr&&cruce(1)&&u.low<=e9.at(-1)&&u.close>e21.at(-1)&&u.close>u.open,
dif(-1)<-0.2*atr&&cruce(-1)&&u.high>=e9.at(-1)&&u.close<e21.at(-1)&&u.close<u.open,
"Retroceso tras cruce de medias","Sin retroceso válido o medias planas");
const u20=c.slice(-20),m=media(u20),ds=Math.sqrt(media(u20.map(x=>(x-m)**2))),r14=rsi(c,14);
pon(NOMBRES[3],u.close<m-2*ds&&r14<30,u.close>m+2*ds&&r14>70,"Cierre fuera de la banda con RSI extremo","Dentro de las bandas o RSI sin extremo");
return r;
}
// Si las estrategias con señal coinciden, esa es la dirección; si se contradicen, no operar.
export function decide(r,elegidas){
const d=new Set(elegidas.map(n=>r[n].d).filter(x=>x!=="NEUTRAL"));
return d.size===1?[...d][0]:"NEUTRAL";
}
// CRT (post de Reddit): V2 rompe un extremo de V1 y cierra dentro; se entra en la apertura de V3.
export function crt(v){
const a=v.at(-2),b=v.at(-1),mechas=a.high>Math.max(a.open,a.close)&&a.low<Math.min(a.open,a.close),dentro=b.close<a.high&&b.close>a.low;
if(!mechas||!dentro)return null;
if(a.close>a.open&&b.high>a.high&&b.close<b.open)return "DOWN";
if(a.close<a.open&&b.low<a.low&&b.close>b.open)return "UP";
return null;
}
// Tendencia: media de 20 velas subiendo y precio encima (o lo contrario).
function tendencia(v){
const m=fin=>media(v.slice(fin-20,fin).map(x=>x.close)),ahora=m(v.length),antes=m(v.length-5),c=v.at(-1).close;
return c>ahora&&ahora>antes?"UP":c<ahora&&ahora<antes?"DOWN":null;
}
export const CRT=["CRT","CRT a favor de tendencia"];
export async function comprobar(api,avisa){
const lista=await api("/rest/v1/oracle_feed?select=asset,name&asset=gt.1000000000000")||[];
const cuenta=Object.fromEntries(NOMBRES.map(n=>[n,Object.fromEntries(PLAZOS.map(h=>[h,{g:0,n:0}]))]));
let velas=0,desde=Infinity,hasta=0,mercados=0;
for(const n of CRT)cuenta[n]=Object.fromEntries(PLAZOS.map(h=>[h,{g:0,n:0}]));
// martingala de 1 paso a 1 min: se duplica en la vela siguiente si la primera pierde
const marti=Object.fromEntries(CRT.map(n=>[n,{n:0,primera:0,segunda:0,nada:0}]));
for(const [k,f] of lista.entries()){
avisa(`Analizando ${f.name} (${k+1} de ${lista.length})…`);
const [d]=await api(`/rest/v1/oracle_feed?select=candles&asset=eq.${f.asset}`,{espera:60000});
const v=d.candles.map(([timestamp,open,high,low,close])=>({timestamp,open,high,low,close}));
const zonas=niveles15(v);let seguidas=1,usadas=0;
for(let i=1;i<v.length-1;i++){
seguidas=v[i].timestamp-v[i-1].timestamp===60000?seguidas+1:1;
if(seguidas<150)continue;
const w=v.slice(i-149,i+1),r=analiza(w,zonas(v[i].timestamp));
const d=crt(w);
r[CRT[0]]={d:d||"NEUTRAL"};r[CRT[1]]={d:d&&tendencia(w)===d?d:"NEUTRAL"};
for(const n of CRT){
const x=v[i+1],y=v[i+2];if(r[n].d==="NEUTRAL"||!y||y.timestamp-v[i].timestamp!==120000||x.close===x.open)continue;
const gana=k=>(k.close>k.open?"UP":k.close<k.open?"DOWN":null)===r[n].d;
marti[n].n++;gana(x)?marti[n].primera++:gana(y)?marti[n].segunda++:marti[n].nada++;
}
for(const h of PLAZOS){
const s=v[i+h];if(!s||s.timestamp-v[i].timestamp!==h*60000||s.close===v[i+1].open)continue;
const real=s.close>v[i+1].open?"UP":"DOWN";
for(const n of [...NOMBRES,...CRT]){if(r[n].d==="NEUTRAL")continue;cuenta[n][h].n++;if(r[n].d===real)cuenta[n][h].g++}
}
usadas++;desde=Math.min(desde,v[i].timestamp);hasta=Math.max(hasta,v[i].timestamp);
if(usadas%1500===0)await new Promise(z=>setTimeout(z));
}
velas+=usadas;if(usadas)mercados++;
}
return {velas,desde,hasta,mercados,cuenta,marti,at:Date.now()};
}
