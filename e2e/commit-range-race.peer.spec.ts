import { test, expect, gotoIpc } from './helpers.js';
const head={id:'newer',shortId:'newer',summary:'Newer',timestamp:20};
const base={id:'older',shortId:'older',summary:'Older',timestamp:10};
const changes={commit:head,baseCommit:null,files:[],blocks:[],connections:[]};
test('peer: late range response after Off cannot restore diff',async({page})=>{
 await gotoIpc(page,{commits:[head,base],changes});
 await page.evaluate(()=>{
  const ipc=Reflect.get(window,'__TAURI_INTERNALS__');const original=ipc.invoke;
  ipc.invoke=(cmd:string,args:unknown)=>cmd==='workspace_commit_range'?new Promise(resolve=>{Reflect.set(window,'releaseRange',async()=>resolve(await original(cmd,args)));}):original(cmd,args);
 });
 const picker=page.getByLabel('Show changes',{exact:true});
 await picker.selectOption('lastCommit');await expect(page.getByText('Reading range…')).toBeVisible();
 await picker.selectOption('off');await page.evaluate(()=>Reflect.get(window,'releaseRange')());
 await expect(picker).toHaveValue('off');await expect(page.locator('.commit-diff-banner')).toHaveCount(0);
 expect(await page.evaluate(()=>Reflect.get(window,'__LW_RANGE_DIFF_INPUT__'))).toBeUndefined();
});
test('peer: changing To resets From and keyboard tab order survives',async({page})=>{
 await gotoIpc(page,{commits:[head,base],changes});
 await page.getByLabel('Show changes',{exact:true}).selectOption('custom');
 const from=page.getByLabel('From (older commit, excluded)'),to=page.getByLabel('To (newer commit, included)');
 await expect(from).toBeEnabled();await from.selectOption('older');
 await to.selectOption('older');await expect(from).toHaveValue('');
 await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'__LW_RANGE_INPUT__'))).toMatchObject({through:'older',preset:{kind:'custom',from:null}});
 await from.focus();await page.keyboard.press('Tab');await expect(to).toBeFocused();
});
