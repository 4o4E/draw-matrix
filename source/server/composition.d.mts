type Source={refs:string[];prompt:string}
export type Part={type:'input_text';text:string}|{type:'input_image';image_url:string}
export function initialTemplate(instruction:string,role:Source,action:Source,style?:Source):string
export function compileTemplate(template:string,role:Source,action:Source,style?:Source):{content:Part[];imageLabels:string[]}
