// Bun may prefix a drive-qualified source label with parent segments.
// Normalize only the generated comment. Resolution of actual inputs and
// validation against the pinned source directory stay separate.
export function sourceLabelPath(label:string,platform=process.platform){
  return platform==='win32'?label.replace(/^(?:\.\.[\\/])+(?=[a-z]:[\\/])/i,''):label;
}

// Bun 1.4 can emit either form, including block comments for cross-drive inputs.
export function rewriteSourceLabels(text:string, map:(path:string)=>string|undefined, platform=process.platform){
  return text.replace(/^\/\/ (.+\.[cm]?[jt]s)$|^\/\* ([^*\r\n]+\.[cm]?[jt]s) \*\/$/gm, (line, single, block)=>{
    const label=map(sourceLabelPath(single??block,platform));
    if (!label) return line;
    return block ? '/* '+label+' */' : '// '+label;
  });
}
