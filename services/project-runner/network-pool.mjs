function cidr(value) {
  const match=String(value).match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/);
  if(!match || match.slice(1,5).some(part=>Number(part)>255) || Number(match[5])>32)throw new Error('Invalid IPv4 network pool');
  const bits=Number(match[5]),size=2**(32-bits);
  const address=match.slice(1,5).reduce((sum,part)=>sum*256+Number(part),0);
  const start=Math.floor(address/size)*size;
  return {start,end:start+size-1,bits};
}
function address(value){return [24,16,8,0].map(shift=>Math.floor(value/2**shift)%256).join('.');}
export function availableSubnet(pool,networks) {
  const range=cidr(pool);
  if(range.bits<12||range.bits>24)throw new Error('PROJECT_NETWORK_POOL must have a prefix between /12 and /24');
  const existing=networks.flatMap(network=>(network.IPAM?.Config??[]).filter(item=>item.Subnet&&!item.Subnet.includes(':')).map(item=>cidr(item.Subnet)));
  for(let start=range.start;start+15<=range.end;start+=16) {
    if(!existing.some(other=>start<=other.end && start+15>=other.start))return `${address(start)}/28`;
  }
  throw new Error('The project network pool is full; expand PROJECT_NETWORK_POOL without overlapping server/VNet/VPN routes');
}
