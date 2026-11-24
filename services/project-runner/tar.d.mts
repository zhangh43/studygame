export function packTar(files:Record<string,string|Buffer>):Buffer;
export function unpackSourceTar(bytes:Buffer):Record<string,string>;
