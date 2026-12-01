// Fixed synthetic market. No network calls.
const ids = Array.from({length:8},(_,i) => '00000000-0000-4000-8000-' + String(i+1).padStart(12,'0'));
const c = {id:ids[0],name:'Учебный подарок',day_volume:'100',zero_commission:false};
const base = {collection_id:c.id,status:'listed',is_owned:false,name:c.name,unlocks_at:null};
const attrs = color => [{type:'model',value:'Classic'},{type:'backdrop',value:color},{type:'symbol',value:'Star'}];
const gifts = [
  {...base,id:ids[1],external_collection_number:42,price:'19',attributes:attrs('Black')},
  {...base,id:ids[2],external_collection_number:43,price:'18',attributes:attrs('Blue')},
  {...base,id:ids[3],external_collection_number:44,price:'15',attributes:attrs('Black'),unlocks_at:'2099-01-01T00:00:00Z'}
];
const order = {collection_id:c.id,status:'pending',scope:{backdrops:['Black']},current_nfts:0,max_nfts:1,expires_at:null};
const offers = [{...order,id:ids[4],amount:'20'}, {...order,id:ids[5],amount:'18'}];
export async function demoApi(path, params = {}) {
  if (path === 'market/config') return {commission:'0.02',rub_course:'100',usd_course:'1.25'};
  if (path === 'collection-offers/collections') return {collections:[structuredClone(c)]};
  if (path === 'collection-offers/' + c.id + '/all') return [{offers:structuredClone(offers)}];
  if (path === 'nfts/search') {
    const results = gifts.filter(g => !params.ids || g.id === params.ids);
    return {results:structuredClone(results)};
  }
  throw Error('Неизвестный учебный запрос');
}
