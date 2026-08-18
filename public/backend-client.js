/* ONMOVE Backend + WebSocket client
   Replaces browser-only persistence with server persistence and live updates.
*/
(function(){
  const API = location.origin + '/api';
  let authToken = sessionStorage.getItem('onmove_backend_token') || localStorage.getItem('onmove_backend_token') || '';
  let ws = null;
  let backendState = {};
  let connected = false;

  async function api(path, options={}){
    const headers = Object.assign({'Content-Type':'application/json'}, options.headers||{});
    if(authToken) headers.Authorization='Bearer '+authToken;
    const r=await fetch(API+path,{...options,headers});
    const data=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(data.error||('HTTP '+r.status));
    return data;
  }
  function setToken(t){authToken=t||''; if(authToken){sessionStorage.setItem('onmove_backend_token',authToken);localStorage.setItem('onmove_backend_token',authToken);} }
  function clearToken(){authToken='';sessionStorage.removeItem('onmove_backend_token');localStorage.removeItem('onmove_backend_token');}

  async function connectSocket(){
    if(!authToken) return;
    try{
      ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/?token='+encodeURIComponent(authToken));
      ws.onopen=()=>{connected=true;};
      ws.onclose=()=>{connected=false; setTimeout(()=>{if(authToken)connectSocket();},1500);};
      ws.onmessage=async ev=>{
        try{
          const m=JSON.parse(ev.data);
          if(m.type==='tab:update'){
            backendState[m.tabId]=m.rows;
            if(state && state.cache) state.cache[m.tabId]=m.rows;
            if(currentUser){
              if(state.activeTab===m.tabId){renderFilterOptions();renderTable();}
              else if(state.activeTab==='driver_issues' || state.activeTab==='maintenance_issues'){renderIssueView(state.activeTab.startsWith('driver')?'driver':'maintenance');}
            }
            if(m.by!==currentUser?.id) showToast('Live update received');
          }
        }catch(e){console.warn('socket message',e);}
      };
    }catch(e){console.warn('WebSocket unavailable',e);}
  }

  async function loadAll(){ const d=await api('/state'); backendState=d.state||{}; return backendState; }

  // Replace existing browser persistence functions with backend versions.
  loadTab = async function(tabId){
    if(!backendState[tabId]) await loadAll();
    const rows=backendState[tabId] || [];
    if(state?.cache) state.cache[tabId]=rows;
    return rows;
  };
  persistTab = async function(tabId){
    const rows=state?.cache?.[tabId] || backendState[tabId] || [];
    try{ const d=await api('/tabs/'+encodeURIComponent(tabId),{method:'PUT',body:JSON.stringify({rows})}); backendState[tabId]=d.rows; if(state?.cache) state.cache[tabId]=d.rows; showToast('Saved'); return true; }
    catch(e){ console.error(e); showToast('Save failed: '+e.message,true); return false; }
  };
  // Official local seed migration must not overwrite the server database.
  runOfficialSync = async function(){};

  // Capture login button before the legacy client-only handler runs.
  document.addEventListener('click',async function(e){
    const loginBtn=e.target.closest('#loginBtn');
    if(!loginBtn) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const id=document.getElementById('loginUser').value.trim().toUpperCase();
    const err=document.getElementById('authError'); err.textContent='';
    try{
      loginBtn.disabled=true; loginBtn.textContent='Signing in…';
      const otp=document.getElementById('loginOtp')?.value.trim()||'';
      const password=document.getElementById('loginPass')?.value||'';
      const d=await api('/auth/login',{method:'POST',body:JSON.stringify({id,password,otp})});
      setToken(d.token); currentUser=d.user; sessionStorage.setItem('onmove_user',d.user.id); localStorage.setItem('onmove_auth_user',d.user.id);
      renderSidebar(); showApp(); await loadAll();
      try{ if(d.user.role==='driver') await selectIssueTab('driver'); else if(d.user.role==='maintenance') await selectIssueTab('maintenance'); else await selectTab(TABS[0].id); }catch(ex){console.warn(ex);}
      await connectSocket();
    }catch(ex){err.textContent=ex.message||'Login failed.';}
    finally{loginBtn.disabled=false; loginBtn.textContent='Sign In';}
  },true);

  // Alok OTP testing via backend; code is returned in test mode until SMS provider is connected.
  document.addEventListener('click',async function(e){
    const b=e.target.closest('#sendOtpBtn'); if(!b)return;
    e.preventDefault(); e.stopImmediatePropagation();
    const id=document.getElementById('loginUser').value.trim().toUpperCase(); const err=document.getElementById('authError');
    try{const d=await api('/auth/otp',{method:'POST',body:JSON.stringify({id})}); document.getElementById('otpTestCode').textContent=d.code; document.getElementById('otpTest').style.display='block'; document.getElementById('loginOtp').focus(); err.textContent='Test OTP generated for mobile ending in 9408.';}catch(ex){err.textContent=ex.message;}
  },true);

  // Logout must also clear the backend session token.
  document.addEventListener('click',function(e){if(e.target.closest('#logoutBtn'))clearToken();},true);

  // Restore a valid backend session after refresh.
  window.addEventListener('load',async()=>{
    if(!authToken) return;
    try{
      await loadAll();
      const id=localStorage.getItem('onmove_auth_user');
      if(!id) return;
      const d=await api('/state');
      const local=JSON.parse(localStorage.getItem('onmove_users')||'[]').find(u=>u.id===id);
      if(local){currentUser=local; renderSidebar(); showApp(); await selectTab(TABS[0].id); await connectSocket();}
    }catch(e){clearToken();}
  });
})();
