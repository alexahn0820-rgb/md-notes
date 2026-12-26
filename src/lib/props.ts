/** 노트 종류(type) 기본 목록 */
export const TYPE_PRESETS = ['메모', '회의록', '아이디어', '할 일', '일지', '자료'];

/** 속성 편집기 자동완성 값 */
export interface PropOptions {
  types: string[];
  projects: string[];
  people: string[];
}
