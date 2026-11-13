import { db, isConfigured, printError } from './supabase-client.js';
const form=document.getElementById('auth-form');
const msg=document.getElementById('auth-message');
const submit=document.getElementById('auth-submit');
function status(text,error=false){msg.textContent=text;msg.className='msg show'+(error?' error':'');}
if(!isConfigured){status('Falta configurar o Supabase. Preencha supabase-config.js com a URL e a chave pública.',true);submit.disabled=true;}
else{
  db.auth.getUser().then(({data})=>{if(data.user)location.replace('app.html');});
  form.addEventListener('submit',async(e)=>{
    e.preventDefault();submit.disabled=true;status('Validando as informações...');
    try{
      const email=document.getElementById('email').value.trim();
      const password=document.getElementById('password').value;
      if(form.dataset.mode==='cadastro'){
        const name=document.getElementById('name').value.trim();
        if(name.length<2)throw Error('Informe seu nome com pelo menos dois caracteres.');
        const {data,error}=await db.auth.signUp({email,password,options:{data:{name},emailRedirectTo:new URL('app.html',location.href).href}});
        if(error)throw error;
        if(data.session){location.replace('app.html');return;}
        status('Cadastro recebido. Confirme seu endereço pelo link enviado ao e-mail.');
      }else{
        const {error}=await db.auth.signInWithPassword({email,password});
        if(error)throw error;
        location.replace('app.html');
      }
    }catch(error){status(printError(error),true)}finally{submit.disabled=false;}
  });
}
