const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),url=require('url');
const ROOT=__dirname, PUBLIC=path.join(ROOT,'public'), DATA=path.join(ROOT,'data.json'), USERS=path.join(ROOT,'users.json'), SEED=path.join(ROOT,'seed-data.json');
const ENV=readJson('.env',null); // unused JSON fallback
try{
  const envText=fs.readFileSync(path.join(ROOT,'.env'),'utf8');
  for(const line of envText.split(/\r?\n/)){
    const m=line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if(m) process.env[m[1]]=m[2];
  }
}catch{}
const PORT=process.env.PORT||3000; const sessions=new Map(), sockets=new Set();
function readJson(f,fb){try{return JSON.parse(fs.readFileSync(f,'utf8'));}catch{return fb;}}
let state=readJson(DATA,null); if(!state){state=readJson(SEED,{}); for(const [k,rows] of Object.entries(state))state[k]=rows.map(r=>({...r,_id:r._id||crypto.randomUUID()})); fs.writeFileSync(DATA,JSON.stringify(state,null,2));}
let users=readJson(USERS,[]);
const safeUser=u=>{const x={...u};delete x.password;return x;};
const token=()=>crypto.randomBytes(32).toString('hex');
function auth(req){const h=req.headers.authorization||'';return sessions.get(h.startsWith('Bearer ')?h.slice(7):'');}
function save(){fs.writeFileSync(DATA,JSON.stringify(state,null,2));}
function send(res,status,data,headers={}){const body=Buffer.from(JSON.stringify(data));res.writeHead(status,{'Content-Type':'application/json','Content-Length':body.length,...headers});res.end(body);}
function broadcast(msg,except){const text=JSON.stringify(msg);for(const s of sockets){if(s!==except)wsSend(s,text);}}
function wsSend(sock,text){const b=Buffer.from(text),len=b.length;let h;if(len<126)h=Buffer.from([0x81,len]);else if(len<65536){h=Buffer.alloc(4);h[0]=0x81;h[1]=126;h.writeUInt16BE(len,2);}else{h=Buffer.alloc(10);h[0]=0x81;h[1]=127;h.writeBigUInt64BE(BigInt(len),2);}sock.write(Buffer.concat([h,b]));}
function handleWs(req,sock){const key=req.headers['sec-websocket-key'];const accept=crypto.createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');const q=new URL(req.url,'http://x').searchParams;const u=sessions.get(q.get('token'));if(!u){sock.end();return;}sock.user=u;sockets.add(sock);wsSend(sock,JSON.stringify({type:'hello',user:u}));let buf=Buffer.alloc(0);sock.on('data',chunk=>{buf=Buffer.concat([buf,chunk]);while(buf.length>=2){const b1=buf[0],b2=buf[1],masked=!!(b2&128);let len=b2&127,off=2;if(len===126){if(buf.length<4)break;len=buf.readUInt16BE(2);off=4;}else if(len===127){if(buf.length<10)break;len=Number(buf.readBigUInt64BE(2));off=10;}const total=off+(masked?4:0)+len;if(buf.length<total)break;let payload=buf.subarray(off,off+len);if(masked){const key=buf.subarray(off,off+4);payload=buf.subarray(off+4,off+4+len).map((v,i)=>v^key[i%4]);}buf=buf.subarray(total);if((b1&0x0f)===8){sock.end();return;}if((b1&0x0f)===1){try{const m=JSON.parse(payload.toString());if(m.type==='draft'&&['planning','admin'].includes(u.role))broadcast({...m,by:u.id},sock);}catch{}}}});sock.on('close',()=>sockets.delete(sock));}
function body(req){return new Promise((resolve,reject)=>{let b='';req.on('data',c=>{b+=c;if(b.length>3e6)req.destroy();});req.on('end',()=>{try{resolve(b?JSON.parse(b):{});}catch(e){reject(e);}});});}
async function api(req,res){const p=url.parse(req.url,true).pathname;
 if(req.method==='POST'&&p==='/api/auth/login'){const x=await body(req),id=String(x.id||'').toUpperCase(),u=users.find(v=>v.id===id);if(!u||!u.active)return send(res,401,{error:'Invalid or disabled User ID.'});if(u.password!==String(x.password||''))return send(res,401,{error:'Invalid User ID or password.'});const t=token();sessions.set(t,{id:u.id,name:u.name,role:u.role});return send(res,200,{token:t,user:safeUser(u)});}

 const u=auth(req);if(!u)return send(res,401,{error:'Unauthorized'});

  if(req.method==='PUT'&&p==='/api/issues/save'){
    if(!['driver','maintenance','planning','admin'].includes(u.role))
      return send(res,403,{error:'Issue update access denied'});

    const x=await body(req);
    const tabId=String(x.tabId||'');
    const rowId=String(x.rowId||'');

    if(!['p_amz','p_planning_1','p_planning_2'].includes(tabId))
      return send(res,400,{error:'Invalid issue sheet'});

    const rows=state[tabId];
    if(!Array.isArray(rows))
      return send(res,400,{error:'Invalid issue sheet data'});

    const row=rows.find(r=>String(r._id)===rowId);
    if(!row)
      return send(res,404,{error:'Issue row not found'});

    if('issueRemark' in x)
      row.issueRemark=String(x.issueRemark||'').trim();

    if('status' in x)
      row.status=String(x.status||'').trim();

    if('issueResolved' in x)
      row.issueResolved=!!x.issueResolved;

    if('issueResolvedBy' in x)
      row.issueResolvedBy=String(x.issueResolvedBy||'');

    if('issueResolvedAt' in x)
      row.issueResolvedAt=String(x.issueResolvedAt||'');

    save();
    broadcast({type:'issue:update',tabId,row,by:u.id});

    return send(res,200,{ok:true,row});
  }
 if(req.method==='GET'&&p==='/api/state')return send(res,200,{state});
 if(req.method==='PUT'&&p.startsWith('/api/tabs/')){const id=decodeURIComponent(p.split('/').pop());if(!Object.prototype.hasOwnProperty.call(state,id))return send(res,400,{error:'Invalid tab'});const x=await body(req);if(!Array.isArray(x.rows))return send(res,400,{error:'rows must be an array'});if(u.role==='driver'){const old=Array.isArray(state[id])?state[id]:[];if(x.rows.length!==old.length)return send(res,403,{error:'Driver Issue users may only update an existing issue'});const changed=[];for(let i=0;i<old.length;i++){if(JSON.stringify(old[i])!==JSON.stringify(x.rows[i]))changed.push(i);}if(changed.length!==1)return send(res,403,{error:'Driver Issue users may update one issue at a time'});const i=changed[0],before=old[i]||{},after=x.rows[i]||{};const allowed=new Set(['issueRemark','remarks','status','issueResolved','issueResolvedBy','issueResolvedAt']);const keys=new Set([...Object.keys(before),...Object.keys(after)]);for(const k of keys){if(!allowed.has(k)&&JSON.stringify(before[k])!==JSON.stringify(after[k]))return send(res,403,{error:'Driver Issue users may only update issue fields'});}if(after.status && after.status!=='Resolved')return send(res,403,{error:'Invalid driver issue status'});if(after.issueResolvedBy && after.issueResolvedBy!==u.id)return send(res,403,{error:'Invalid resolver'});state[id]=x.rows;save();broadcast({type:'tab:update',tabId:id,rows:state[id],by:u.id});return send(res,200,{ok:true,rows:state[id]});}const tabId=decodeURIComponent(p.split('/').pop());
if(tabId!=='v_all' && !['planning','admin'].includes(u.role))
  return send(res,403,{error:'Planning/Admin access required'});state[id]=x.rows;save();broadcast({type:'tab:update',tabId:id,rows:state[id],by:u.id});return send(res,200,{ok:true,rows:state[id]});}
 if(req.method==='GET'&&p==='/api/users'){if(u.role!=='admin')return send(res,403,{error:'Admin only'});return send(res,200,{users:users.map(safeUser)});}
 if(req.method==='PUT'&&p==='/api/users'){if(u.role!=='admin')return send(res,403,{error:'Admin only'});const x=await body(req);if(!Array.isArray(x.users))return send(res,400,{error:'users must be array'});users=users.map(old=>{const n=x.users.find(v=>v.id===old.id);return n?{...old,...n}:old;});fs.writeFileSync(USERS,JSON.stringify(users,null,2));broadcast({type:'users'});return send(res,200,{ok:true});}
 send(res,404,{error:'Not found'});
}
const server=http.createServer(async(req,res)=>{try{if(req.url.startsWith('/api/'))return await api(req,res);if(req.url==='/backend-client.js')return fs.createReadStream(path.join(PUBLIC,'backend-client.js')).pipe(res);return fs.createReadStream(path.join(PUBLIC,'index.html')).pipe(res);}catch(e){console.error(e);send(res,500,{error:'Server error'});}});
server.on('upgrade',(req,sock)=>{if(req.headers.upgrade?.toLowerCase()==='websocket')handleWs(req,sock);else sock.destroy();});
server.listen(PORT,()=>console.log(`ONMOVE backend running at http://localhost:${PORT}`));
