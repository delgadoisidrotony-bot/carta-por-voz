/* Conexión con la API (Supabase).
   La clave "publishable" es pública por diseño: lo que cada uno puede hacer
   lo deciden las reglas de la base de datos (supabase/esquema.sql). */
window.CARTA_CONFIG = {
  url: 'https://swpmvnqbuddyoxhtcklb.supabase.co',
  key: 'sb_publishable_D93x1gAQ3x8rgeZL5TtCsw_y75IsHpV',
  zona: 'America/Lima',
  mesas: 15
};
/* Fecha de hoy en Lima (AAAA-MM-DD), igual para todos los celulares */
window.hoyLima = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
