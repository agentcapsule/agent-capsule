import {test,expect} from 'bun:test';
import {runInNewContext} from 'node:vm';
import {win32} from 'node:path';
import {openCollection} from '../src/history/browser-opener.ts';
import {installationGuide} from '../src/history/browser-guide.ts';

const link='http://127.0.0.1:12345/example';
async function open(platform:NodeJS.Platform,handler:string,match:RegExp,ok=true){
  const attempts:string[][]=[];
  const env={ProgramFiles:win32.resolve('C:','\\','Programs')};
  const launched=await openCollection(link,{platform,env,home:'user',
    query:async()=>platform==='win32'?'   ProgId    REG_SZ    '+handler:handler,
    exists:path=>match.test(path),
    launch:async args=>{
      attempts.push(args);
      expect(args.at(-1)).toBe(link);
      return ok && (match.test(args[0]) || ['open','xdg-open','explorer.exe'].includes(args[0]));
    },
  });
  return {attempts,launched};
}

test('supported system associations keep the default profile on each OS',async()=>{
  for(const [platform,handler,exe] of [
    ['win32','MSEdgeHTM','explorer.exe'],['win32','BraveHTML','explorer.exe'],
    ['darwin','com.brave.Browser','open'],['darwin','com.google.Chrome','open'],
    ['linux','microsoft-edge.desktop','xdg-open'],['linux','chromium_chromium.desktop','xdg-open'],
    ['linux','brave-browser.desktop','xdg-open'],['linux','google-chrome.desktop','xdg-open'],
    ['linux','','xdg-open'],
  ] as const)expect((await open(platform,handler,/./)).attempts).toEqual([[exe,link]]);
});

test('unsupported handlers select installed browsers, then keep the guide available if none is found',async()=>{
  for(const name of ['chrome','brave','msedge']){
    const {attempts}=await open('win32','FirefoxURL',new RegExp(name+'[.]exe$'));
    expect(attempts).toHaveLength(1);
    expect(attempts[0][0].endsWith(name+'.exe')).toBe(true);
  }
  for(const app of ['Google Chrome','Microsoft Edge','Brave Browser','Chromium']){
    const {attempts}=await open('darwin','com.apple.Safari',new RegExp('^user/Applications/'+app+'[.]app$'));
    expect(attempts).toEqual([['open','-a','user/Applications/'+app+'.app',link]]);
  }
  for(const cmd of ['google-chrome','chromium','chromium-browser','microsoft-edge','brave-browser']){
    const {attempts}=await open('linux','firefox.desktop',new RegExp('^'+cmd+'$'));
    expect(attempts.at(-1)).toEqual([cmd,link]);
    expect(attempts.some(([exe])=>exe==='xdg-open')).toBe(false);
  }
  expect((await open('darwin','com.apple.Safari',/^$/)).attempts).toEqual([['open',link]]);
  expect((await open('linux','firefox.desktop',/^$/)).attempts.at(-1)).toEqual(['xdg-open',link]);
  expect((await open('win32','FirefoxURL',/^$/,false)).launched).toBe(false);
});

test('a failed default dispatch tries another installed browser without modifying the association',async()=>{
  for(const platform of ['darwin','linux','win32'] as const){
    const attempts:string[][]=[];
    const result=await openCollection(link,{platform,home:'user',env:{ProgramFiles:win32.resolve('C:','\\','Apps')},
      query:async()=>({darwin:'com.microsoft.edgemac',linux:'google-chrome.desktop',win32:'ProgId REG_SZ ChromeHTML'})[platform],
      exists:()=>true,launch:async args=>{attempts.push(args);return attempts.length===2;}});
    expect(result).toBe(true);
    expect(attempts[0]).toEqual([{darwin:'open',linux:'xdg-open',win32:'explorer.exe'}[platform],link]);
    expect(attempts[1]).not.toEqual(attempts[0]);
  }
});

async function render(ua:string,platform:NodeJS.Platform='linux',brave=false){
  const html=installationGuide('folder<&>','chrome-extension://example','example',['gemini'],Date.now()+10000,platform,'year');
  const elements=new Map<string,{hidden:boolean;textContent:string;onclick?:()=>Promise<void>}>();
  for(const tag of html.matchAll(/<[^>]* id="(\w+)"[^>]*>/g))
    elements.set(tag[1],{hidden:tag[0].includes(' hidden'),textContent:''});
  const get=(name:string)=>elements.get(name)!;
  let copied='',probes=0;
  runInNewContext(html.match(/<script[^>]*>([\s\S]*?)<\/script>/)![1],{
    navigator:{userAgent:ua,brave,clipboard:{writeText:(s:string)=>{copied=s;}}},
    document:{getElementById:get},location:new URL(link),setTimeout:()=>{},
    fetch:async()=>{probes++;return {ok:false};},
  });
  await Promise.resolve();
  await get('copyLink').onclick!();
  return {get,html,copied,probes};
}
test('Chrome, Edge, Chromium and Brave see their manager, developer mode and folder button',async()=>{
  for(const [ua,scheme,brave] of [['Chrome/133','chrome',false],['Chromium/130','chrome',false],
    ['Chrome/130 Edg/130','edge',false],['Chrome/135','brave',true]] as const){
    const {get,probes}=await render(ua,'linux',brave);
    expect(get('address').textContent).toBe(scheme+'://extensions/');
    expect(get('developer').textContent).toMatch(/Developer mode|开发/);
    expect(get('install').hidden).toBe(false);
    expect(get('handoff').hidden).toBe(true);
    expect(get('show').hidden).toBe(false);
    expect(probes).toBe(1);
  }
});
test('Firefox and Safari offer the local URL and ZIP instead of probing an extension',async()=>{
  for(const ua of ['Firefox/110','Version/17.5 Safari/605.1.15','Mobile Chrome/131']){
    const {get,copied,probes,html}=await render(ua,'darwin');
    expect(get('install').hidden).toBe(true);
    expect(get('address').textContent).toBe('');
    expect(get('handoff').hidden).toBe(false);
    expect(copied).toBe(link);
    expect(probes).toBe(0);
    expect(html).toContain('cap recall import');
    expect(html).toContain('cap recall --safari --harness gemini --web-range year');
    expect(html).toContain('Cmd + Shift + G');
    expect(html).toContain('folder&lt;&amp;&gt;');
  }
  expect((await render('Firefox/110')).html).toContain('Ctrl + L');
  expect((await render('Firefox/110','win32')).html).toMatch(/picker’s address bar|文件夹选择框的地址栏/);
});
