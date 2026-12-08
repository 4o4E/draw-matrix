type Source={refs:string[];prompt:string}
export type Part={type:'input_text';text:string}|{type:'input_image';image_url:string}
export type VideoMode='edit'|'reference'|'extend'|'auto'
export const videoModes:Record<VideoMode,string>
export function defaultActionInstruction(instruction:string,refs:string[]):string
export function usesVideo(parts:Part[]):boolean
export type VideoParameters={omni_reference_task_type?:VideoMode;ratio?:string;duration?:number;resolution?:string;generate_audio:boolean}
export function videoParameters(mode?:VideoMode):VideoParameters
export function initialTemplate(instruction:string,role:Source,action:Source,style?:Source):string
export function compileTemplate(template:string,role:Source,action:Source,style?:Source):{content:Part[];imageLabels:string[]}
