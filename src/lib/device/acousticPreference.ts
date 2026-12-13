const key='biobeat-acoustic-context';
export const isAcousticContextEnabled=()=>{try{return localStorage.getItem(key)==='yes';}catch{return false;}};
export const setAcousticContextEnabled=(enabled:boolean)=>{try{localStorage.setItem(key,enabled?'yes':'no');}catch{/* no permission persistence */}};
