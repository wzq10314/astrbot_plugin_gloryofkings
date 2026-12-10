// Isolate pushStore I/O, not the code which computes outcomes and rank changes.
export async function resolve(s,ctx,next) {
  const stubs = {
    './yamlUtils.js':'export const readYamlFile=()=>({}),writeYamlFile=()=>{};',
    './safeStore.js':'export const quarantineCorrupt=()=>{};',
    './api.js':'export default {};',
    './cache.js':'export default {};',
    './hotState.js':'export const hotBox=(_,x)=>x;',
    './battleArchive.js':'export const archiveBattles=()=>{};',
    './rankStore.js':'export const normalizeName=x=>String(x??"");',
    './groupIndex.js':'export const detectLeftGroups=()=>[];',
    '#components':'export const PluginData=".";',
  };
  if(ctx.parentURL?.endsWith('/utils/pushStore.js') && Object.hasOwn(stubs,s))
    return {url:'data:text/javascript,'+encodeURIComponent(stubs[s]),shortCircuit:true};
  return next(s,ctx);
}
