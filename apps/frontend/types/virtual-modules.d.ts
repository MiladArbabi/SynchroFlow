// Built by vite-plugins/vite-plugin-lasyncro-modules.ts.
declare module 'virtual:lasyncro-modules' {
  const modules: Array<{ id: string; load: () => Promise<unknown> }>;
  export default modules;
}
