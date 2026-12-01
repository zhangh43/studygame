export function portRange(start?:string|number,end?:string|number):{start:number;end:number};
export class PortRegistry {
 constructor(directory:string,prefix:string,range?:{start:number;end:number});
 load():Promise<void>;
 allocate(id:string,environment:string):Promise<{id:string;env:string;port:number}>;
 lookup(port:number):{id:string;env:string;port:number}|null;
}
