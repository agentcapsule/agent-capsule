import assert from 'node:assert/strict';
import {it} from 'node:test';
import {allow,BACKGROUND_CONTEXT as context,constant} from '@earendil-works/pi-roam/v1';
import {PiKeys} from '@earendil-works/pi-roam/v1/commands';
import {pageStandIns,type StandIn} from '@earendil-works/pi-roam/v1/testing/page';
import {waitFor} from '@testing-library/dom';
import {Capsule} from '../contract.ts';
import facet from '../web.tsx';

// Real page hooks, menu and RPC contract. Opening a picker may list sessions
// but never saves one until the owner confirms the selection.
for(const label of ['Sessions','Save','Export','Inspect','Load']){
  it('Capsule '+label+' only sends explicit owner actions',async()=>{
    Object.defineProperty(navigator,'platform',{value:'Win32',configurable:true});
    const calls:{action:string;value:string}[]=[];
    const server:StandIn={serve(host){
      host.serve(PiKeys,()=>({keys:constant({}),admin:constant({})}),{
        admit:(_params,principal)=>{
          assert.equal(principal.kind,'person');
          return constant(allow({person:principal.person}));
        },
      });
      host.serve(Capsule,()=>({run:async args=>{
        calls.push(args);
        if(args.action==='sessions')return JSON.stringify({sessions:[
          {id:'busy@default:1',preview:'Worker is busy',unavailable:true,project:''},
          {id:'one@default:1',preview:'Find a hotel',project:'travel'},
          {id:'two@default:23',title:'Balcony garden',preview:'Grow herbs',project:'garden'},
        ]});
        if(args.action==='save')return JSON.stringify({image:'a'.repeat(64)});
        return 'Receipt for '+label;
      }}),
        {admit:()=>constant(allow({}))});
    }};
    const page=await pageStandIns({
      builtIns:['commands','things','preferences'],serve:[server],
      facets:[{name:'agentcapsule.capsule',facet}],
    },context);
    try{
      page.render(<p/>);
      const name='Capsule '+label;
      const item=await waitFor(async()=>{
        if(!document.querySelector('[data-command-menu]'))await page.user.keyboard('{Control>}k{/Control}');
        const row=document.querySelector<HTMLElement>('[data-command-menu] [data-command-row="'+name+'"]');
        assert.ok(row);
        return row;
      });
      await page.user.click(item);
      if(label==='Save'||label==='Sessions'){
        const list={action:'sessions',value:'picker'};
        await page.screen.findByText('Balcony garden');
        assert.deepEqual(calls,[list]);
        assert.equal(page.screen.getByRole('option',{name:/Worker is busy/}).getAttribute('aria-disabled'),'true');
        await page.user.keyboard(label==='Save'?'herbs':'balcony');
        await waitFor(()=>assert.equal(page.screen.queryByText('Find a hotel'),null));
        await page.user.click(page.screen.getByText('Balcony garden'));
        await page.screen.findByText('Grow herbs');
        await page.screen.findByText('two@default:23');
        assert.deepEqual(calls,[list]);
        await page.user.click(page.screen.getByRole('button',{name:'Back to sessions'}));
        await page.user.click(await page.screen.findByRole('button',{name:'Refresh'}));
        await page.user.click(await page.screen.findByText('Balcony garden'));
        await page.user.click(await page.screen.findByRole('button',{name:'Capsule Save'}));
        await page.screen.findByText('Saved to Capsule');
        assert.deepEqual(calls,[list,list,{action:'save',value:'two@default:23'}]);
      }else{
        await page.user.type(await page.screen.findByRole('textbox'),'fixture');
        await page.user.click(await page.screen.findByRole('button',{name}));
        await page.screen.findByText('Receipt for '+label);
        assert.deepEqual(calls,[{action:label.toLowerCase(),value:'fixture'}]);
      }
      assert.deepEqual(page.errors,[]);
    }finally{await page.close(context);}
  });
}
