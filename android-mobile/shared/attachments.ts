export type AttachmentKind='image'|'folder'|'document'|'jar'|'log'
export interface MobileAttachment {path:string;kind:AttachmentKind;revision:string;bytes:number;preview:string}
export const attachmentKinds=['image','folder','document','jar','log'] as const
