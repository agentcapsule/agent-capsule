import {defineFacet,Translations} from '@earendil-works/pi-roam/v1';
import {command,pageHold,useAction,useCommand,useHeld,useMessageText} from '@earendil-works/pi-roam/v1/web';
import {CommandItem,useCommandMenuQuery} from '@earendil-works/pi-roam/v1/web/commands';
import {useEffect,useState} from 'react';
import type {sessionOptions} from './actions.ts';
import {Capsule} from './contract.ts';
import {capsulePlugin} from './plugin.ts';

const labels={
  sessions:'Capsule Sessions',save:'Capsule Save',export:'Capsule Export',inspect:'Capsule Inspect',load:'Capsule Load',
};
const copy={
  loading:'Looking for sessions…',empty:'No sessions in this Pi.',noMatch:'No matches. Try a different search.',
  search:'Search above by title, message, project or ID',refresh:'Refresh',back:'Back to sessions',
  limit:'Showing recent sessions. Older conversations may be missing.',sessionId:'Session ID',
  reference:'Local Capsule name or image ID',working:'Working…',saved:'Saved to Capsule',details:'Save details',
  compacted:'Compacted conversation',conversation:'Conversation',history:'History only',
};
const messages=capsulePlugin.messages({en:{...labels,...copy},zh:{...labels,
  loading:'正在查找会话…',empty:'当前实例没有会话',noMatch:'未找到匹配项，请换个关键词',
  search:'在上方搜索标题、消息、项目或会话 ID',refresh:'刷新',back:'返回会话列表',
  limit:'仅列出最近的会话，较早的会话可能未显示。',sessionId:'会话 ID',
  reference:'本地 Capsule 名称或镜像 ID',working:'处理中…',saved:'已保存到 Capsule',details:'保存详情',
  compacted:'已压缩的会话',conversation:'会话',history:'仅历史记录',
}});
type Action=keyof typeof labels;
const read=[] as const;

const stack={display:'grid',gap:12,padding:'12px 14px',minWidth:0,overflowWrap:'anywhere'} as const;
const bar={display:'flex',flexWrap:'wrap',gap:10,alignItems:'center',justifyContent:'space-between'} as const;
const button={padding:'6px 12px',minHeight:32,font:'inherit',color:'inherit',borderRadius:8,
  background:'transparent',border:'1px solid var(--semantic-color-border-secondary, #aaa)'};
const primary={...button,marginInlineStart:'auto',borderColor:'transparent',
  background:'var(--semantic-color-background-fill-primary, #236383)',color:'var(--semantic-color-text-on-primary-fill, white)'};
type List=ReturnType<typeof sessionOptions>;
type Choice=List['sessions'][number];

function description(item:Choice,history:string){
  const date=item.updated?new Date(item.updated).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
  return [item.historyOnly?history:item.project,date,item.unavailable?item.id.split('@')[0]?.slice(-8):''].filter(Boolean).join(' · ');
}

function Panel({action}:{action:Action}){
  const hold=useHeld(Capsule,{},read);
  const held=hold.kind==='ready'?hold.held:undefined;
  const {run,pending,error}=useAction(held);
  const query=useCommandMenuQuery().trim().toLowerCase();
  const translate=useMessageText();
  const text=(key:keyof typeof copy)=>translate(messages.message(key));
  const title=(item:Choice)=>item.title || item.preview || text(item.compacted?'compacted':'conversation');
  const picker=action==='sessions'||action==='save';
  const [list,setList]=useState<List>();
  const [selected,select]=useState<Choice>();
  const [refresh,reload]=useState(0);
  const [value,setValue]=useState('');
  const [receipt,setReceipt]=useState<{raw:string;image?:string}>();
  useEffect(()=>{
    if(!held || !picker)return;
    let current=true;
    setList(undefined);
    void run(async ctx=>{
      const raw=await held.plain.run({action:'sessions',value:'picker'},ctx);
      const result=JSON.parse(raw) as List;
      if(!Array.isArray(result?.sessions))throw new Error('Refresh the Capsule plugin and try again.');
      return result;
    }).then(result=>{
      if(current && result.kind==='done')setList(result.value);
    });
    return ()=>{current=false;};
  },[held,picker,run,refresh]);
  if(!held)return <p style={stack}>{hold.kind==='loading'?'Opening Capsule…':'Capsule requires a Pi owner.'}</p>;
  if(picker && !selected){
    const matches=list?.sessions.filter(item=>[title(item),item.preview,item.project,item.id].some(s=>s.toLowerCase().includes(query)));
    return <>
      <div style={{...bar,padding:'10px 14px'}}>
        <small role="status">{error || text(!list?'loading':!list.sessions.length?'empty':!matches?.length?'noMatch':'search')}</small>
        <button type="button" style={button} disabled={pending} onClick={()=>reload(n=>n+1)}>{text('refresh')}</button>
      </div>
      {matches?.map(item=><CommandItem key={item.id} title={title(item)} hint={description(item,text('history'))}
        disabled={item.unavailable} onContinue={()=>select(item)}/>)}
      {list?.truncated && <small style={stack}>{text('limit')}</small>}
    </>;
  }
  return <form style={stack} onSubmit={event=>{
    event.preventDefault();
    if(pending || (picker && (!selected || selected.unavailable || receipt)))return;
    setReceipt(undefined);
    void run(async ctx=>{
      const raw=await held.plain.run({action:picker?'save':action,value:selected?.id??value.trim()},ctx);
      if(!picker)return {raw};
      const image=JSON.parse(raw)?.image;
      if(typeof image!=='string' || !image)throw new Error('Invalid Capsule save receipt');
      return {raw,image};
    }).then(result=>{
      if(result.kind==='done')setReceipt(result.value);
    });
  }}>
    {selected?<div style={{display:'grid',gap:6,minWidth:0}}>
      <strong>{title(selected)}</strong>
      {selected.title && selected.preview && selected.preview!==selected.title && <span>{selected.preview}</span>}
      <small>{description(selected,text('history'))}</small>
      <details open={action==='sessions'}><summary>{text('sessionId')}</summary><code>{selected.id}</code></details>
    </div>:<label style={{display:'grid',gap:8,minWidth:0}}>{text('reference')}
      <input required maxLength={512} style={{width:'100%',minWidth:0,boxSizing:'border-box'}}
        disabled={pending} value={value} onChange={event=>{setValue(event.target.value);setReceipt(undefined);}}/></label>}
    <div style={bar}>
      {selected && <button type="button" style={button} disabled={pending}
        onClick={()=>{select(undefined);setReceipt(undefined);if(error)reload(n=>n+1);}}>{text('back')}</button>}
      {(!picker || !receipt) && <button style={primary} type="submit"
        disabled={pending || (!picker && !value.trim())}>{pending?text('working'):picker?labels.save:labels[action]}</button>}
    </div>
    {error && <div role="alert">{error}</div>}
    {receipt?.image?<div role="status" style={{display:'grid',gap:8,minWidth:0}}>
      <strong>{text('saved')}</strong>
      <code>{receipt.image}</code>
      <details><summary>{text('details')}</summary><pre style={{whiteSpace:'pre-wrap'}}>{receipt.raw}</pre></details>
    </div>:receipt && <pre role="status" style={{whiteSpace:'pre-wrap'}}>{receipt.raw}</pre>}
  </form>;
}

export default defineFacet((_host,self)=>{
  self.contribute(Translations,messages.translations);
  for(const action of Object.keys(labels) as Action[]){
    const item={id:capsulePlugin.id(action),title:messages.message(action)};
    command(self,item);
    pageHold(self,function CapsuleCommand(){
      useCommand(item,()=>({page:<Panel action={action}/>}));
      return null;
    });
  }
});
