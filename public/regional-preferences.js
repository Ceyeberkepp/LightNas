export const regionalLanguages = Object.freeze(['en-US','es-MX']);
export const regionalDateFormats = Object.freeze(['locale','mdy','dmy','iso']);
export const defaultRegional = Object.freeze({language:'en-US',timeZone:'browser',dateFormat:'locale'});

export function validatedRegional(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 3 ||
      !regionalLanguages.includes(input.language) || !regionalDateFormats.includes(input.dateFormat) ||
      typeof input.timeZone !== 'string' || input.timeZone.length > 80) return null;
  let zone = input.timeZone;
  if (zone !== 'browser') {
    if (!/^(?:UTC|[A-Za-z_+-]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(zone)) return null;
    try { zone = new Intl.DateTimeFormat('en-US',{timeZone:zone}).resolvedOptions().timeZone; } catch { return null; }
  }
  return {language:input.language,timeZone:zone,dateFormat:input.dateFormat};
}

export function regionalDate(value,input,{dateOnly=false}={}) {
  const date = new Date(value);
  if (value == null || !Number.isFinite(date.getTime())) return '—';
  const {language,timeZone,dateFormat} = validatedRegional(input) ?? defaultRegional;
  const zone = timeZone === 'browser' ? undefined : timeZone;
  if (dateFormat === 'locale') {
    return new Intl.DateTimeFormat(language,{timeZone:zone,dateStyle:'medium',...(dateOnly?{}:{timeStyle:'short'})}).format(date);
  }
  const fields = Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'})
    .formatToParts(date).map(part => [part.type,part.value]));
  const {year,month,day} = fields;
  const dateText = dateFormat === 'iso' ? [year,month,day].join('-') : (dateFormat === 'dmy' ? [day,month,year] : [month,day,year]).join('/');
  return dateOnly ? dateText : dateText+' · '+new Intl.DateTimeFormat(language,{timeZone:zone,timeStyle:'short'}).format(date);
}

const strings = {
  'en-US': {title:'Language & region', language:'Display language',zone:'Display time zone',format:'Date format',browser:'Use this device’s time zone',automatic:'Use language default',preview:'Preview',save:'Save preferences',cancel:'Cancel',saved:'Regional preferences saved.',note:'These preferences follow your account. Spanish is available for the main navigation, Support controls, regional settings, and formatted dates; other screens may still be in English. This does not change the NAS clock.'},
  'es-MX': {title:'Idioma y región', language:'Idioma de visualización',zone:'Zona horaria de visualización',format:'Formato de fecha',browser:'Usar la zona horaria del dispositivo',automatic:'Usar el formato del idioma',preview:'Vista previa',save:'Guardar preferencias',cancel:'Cancelar',saved:'Preferencias regionales guardadas.',note:'Estas preferencias se guardan en tu cuenta. El español está disponible para la navegación principal, los controles de soporte, la configuración regional y las fechas; otras pantallas pueden seguir en inglés. Esto no cambia el reloj del NAS.'},
};
export const regionalStrings = language => strings[language === 'es-MX' ? language : 'en-US'];
