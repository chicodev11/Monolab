export const isNbtEditable = (name: string) =>
  !name.includes("!/") && /\.(dat|dat_old|nbt|schem|schematic|litematic|mca|mcr)$/i.test(name);
