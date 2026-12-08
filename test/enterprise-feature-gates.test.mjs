import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveFeatureGates,enterpriseRouteFeature,enterpriseStorageFeature} from '../src/feature-gates.mjs';
test('local configuration cannot grant unsigned Enterprise access',()=>{
 const result=resolveFeatureGates({edition:'enterprise',verified:false,enterpriseUseAllowed:true,features:{saml_sso:true}},{sso:true});
 assert.equal(result.enforce,true);assert.equal(result.features.sso,false);
});
test('only signed Enterprise entitlements unlock features and admin can restrict them',()=>{
 const license={edition:'enterprise',verified:true,enterpriseUseAllowed:true,features:{saml_sso:true,multi_site_replication:true}};
 assert.equal(resolveFeatureGates(license).features.sso,true);
 assert.equal(resolveFeatureGates(license).features.replication,true);
 assert.equal(resolveFeatureGates(license,{sso:false}).features.sso,false);
 assert.equal(resolveFeatureGates({...license,edition:'community'}).features.sso,false);
 assert.equal(resolveFeatureGates(license).features.branding,false);
});
test('paid configuration mutations are guarded while removing configuration is not blocked',()=>{
 assert.equal(enterpriseRouteFeature('POST','/api/security/identity-providers'),'sso');
 assert.equal(enterpriseRouteFeature('DELETE','/api/security/identity-providers/00000000-0000-0000-0000-000000000000'),null);
 assert.equal(enterpriseStorageFeature({type:'protection.task.save',kind:'replication'}),'replication');
 assert.equal(enterpriseStorageFeature({type:'protection.task.save',kind:'rsync'}),null);
 assert.equal(enterpriseStorageFeature({type:'replication.profile.save'}),'replication');
});
