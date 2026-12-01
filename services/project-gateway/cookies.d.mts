type Target={id:string;env:string};
export function ownerCookieName(target:Target):string;
export function requestCookies(header:string,secret:string,target:Target,path:string):string;
export function responseCookies(cookies:string[],secret:string,target:Target,path:string,secure:boolean):string[];
