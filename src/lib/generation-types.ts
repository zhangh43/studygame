export type StudioMessage = { id:string;role:string;content:string;createdAt:string };
export type StudioGame = { id:string;title:string;status:'draft'|'published';publicSlug:string;draftRevision:number;publishedRevision:number|null };
export type GenerationJob = {
 id:string;status:'running'|'succeeded'|'failed';createdAt:string;finishedAt:string|null;
 progress:string|null;heartbeatAt:string|null;error:string|null;
};
export type GenerationSnapshot = { game:StudioGame;messages:StudioMessage[];job:GenerationJob|null };
