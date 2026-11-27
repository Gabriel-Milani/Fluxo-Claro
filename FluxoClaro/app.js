import { db, isConfigured } from './supabase-client.js';

// O deploy pode acontecer antes da migração: o painel anterior continua disponível.
async function start() {
  if (!isConfigured) return import('./app-legacy.js');
  const session = await db.auth.getSession();
  if (!session.data?.session) return import('./app-legacy.js');
  const { error } = await db.from('organizations').select('kind,metering_mode').limit(0);
  const missing = error && (['42703','PGRST204'].includes(error.code) || /column .* does not exist/i.test(error.message));
  if (missing) return import('./app-legacy.js');
  if (error) throw error;
  return import('./app-v2.js');
}
start().catch(error => {
  const loading = document.getElementById('loading');
  loading.hidden = false;
  loading.querySelector('p').textContent = `Não foi possível carregar o painel: ${error.message}. Atualize a página para tentar novamente.`;
  loading.querySelector('.spinner')?.remove();
});
