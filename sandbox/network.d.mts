export function isPublicAddress(address:string):boolean;
export function isLoopbackHost(host:string):boolean;
export function publicUrl(input:string|URL,options?:{allowHttp?:boolean;devOrigins?:string[]}):URL;
export function publicLookup(host:string,options?:{allowLoopback?:boolean}):Promise<{address:string;family:number}[]>;
