export function recipeCatalogTsv(recipes) {
  const cell = value => value.replace(/[\t\r\n]+/g,' ').trim();
  const rows = [...recipes]
    .sort((a,b)=>a.name.localeCompare(b.name,'ru') || a.id.localeCompare(b.id))
    .map(({id,name,category})=>[id,name,category].map(cell).join('\t'));
  return ['id\tназвание\tкатегория',...rows].join('\n')+'\n';
}
