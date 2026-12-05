// The reserved name identifies the catalog/instance, while Docker labels
// establish ownership. A legacy name + known image is only a removal candidate;
// it must never grant privileged terminal or credential access.
export function appContainerIdentity(value, catalog) {
  const name=String(value?.Name||'').replace(/^\//,'');
  const id=String(value?.Id||'');
  if(!/^[a-f0-9]{64}$/.test(id)||!/^lightnas-app-[a-z0-9][a-z0-9-]{0,90}$/.test(name))return null;
  const matches=catalog.filter(app=>name==='lightnas-app-'+app.id||name.startsWith('lightnas-app-'+app.id+'-')).sort((a,b)=>b.id.length-a.id.length);
  const labels=value?.Config?.Labels||{};
  const app=labels['lightnas.catalog']?matches.find(a=>a.id===labels['lightnas.catalog']):matches[0];
  if(!app)return null;
  const base='lightnas-app-'+app.id;
  const instanceName=name===base?'default':name.slice(base.length+1);
  if(!/^[a-z0-9][a-z0-9-]{0,30}$/.test(instanceName)||(name!==base&&instanceName==='default'))return null;
  // Explicit negative ownership overrides the legacy compatibility path.
  if(Object.hasOwn(labels,'lightnas.managed')&&labels['lightnas.managed']!=='true')return null;
  const owned=labels['lightnas.managed']==='true'||labels['lightnas.catalog']===app.id;
  const canonicalImage=image=>String(image||'').replace(/^(?:docker\.io\/|index\.docker\.io\/)/,'');
  if(!owned&&canonicalImage(value?.Config?.Image)!==canonicalImage(app.image))return null;
  return {name,containerId:id,catalogId:app.id,instanceName,legacy:!owned,running:value?.State?.Running===true};
}

export function authorizeAppContainer(value,catalog,{name,catalogId,containerId,action,confirmation}={}){
  const identity=appContainerIdentity(value,catalog);
  if(!identity||identity.name!==name||(catalogId&&identity.catalogId!==catalogId))
    throw Object.assign(new Error('Only verified LightNAS App Store containers can be controlled here.'),{status:403});
  if(containerId!==undefined&&containerId!==identity.containerId)
    throw Object.assign(new Error('Application container changed. Refresh the inventory before trying again.'),{status:409});
  if(identity.legacy&&(action!=='remove'||containerId!==identity.containerId||confirmation!==identity.name))
    throw Object.assign(new Error('Legacy app container: refresh and confirm removal of the exact container. Privileged controls require managed ownership labels.'),{status:403});
  return identity;
}
