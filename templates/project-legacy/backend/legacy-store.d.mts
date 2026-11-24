import type { DatabaseSync } from 'node:sqlite';
export type SchoolUser={id:string;name:string;username:string;role:'administrator'|'teacher'|'homeroom'|'student';homeroomId:string|null};
export type SchoolRecord={id:string;type:string;data:Record<string,unknown>;version:number;updatedAt:string};
export class ProjectError extends Error { status:number; constructor(message:string,status?:number); }
export class ProjectStore {
 constructor(filename:string); connection:DatabaseSync;close():void;initialized():boolean;
 authenticate(token?:string):SchoolUser|null;setup(input:unknown,owner:boolean):Promise<SchoolUser>;
 login(username:string,password:string):Promise<{user:SchoolUser;token:string}>;logout(token?:string):void;
 createUser(actor:SchoolUser,input:unknown):Promise<SchoolUser>;users(actor:SchoolUser):SchoolUser[];
 get(type:string,id:string):SchoolRecord|null;list(actor:SchoolUser,type:string):SchoolRecord[];
 save(actor:SchoolUser,input:unknown):SchoolRecord;submitLesson(actor:SchoolUser,input:unknown):SchoolRecord;completeFollowUp(actor:SchoolUser,input:unknown):SchoolRecord;
 photoMetadata(actor:SchoolUser):Record<string,unknown>[];photo(actor:SchoolUser,id:string):Record<string,unknown>;
 uploadPhotos(actor:SchoolUser,input:unknown,files:{mime:string;bytes:Buffer}[]):Record<string,unknown>[];
 moderatePhoto(actor:SchoolUser,input:unknown):Record<string,unknown>|undefined;
}
export const entityTypes:readonly string[];
