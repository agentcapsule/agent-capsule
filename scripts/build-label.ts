// Bun may label a module on another Windows drive as "../../../C:/...".
// Normalize only the generated comment. Resolution of actual inputs and
// validation against the pinned source directory stay separate.
export function sourceLabelPath(label:string,platform=process.platform){
  return platform==='win32'?label.replace(/^(?:\.\.[\\/])+(?=[a-z]:[\\/])/i,''):label;
}
