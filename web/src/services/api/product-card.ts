import type { ProductCard } from "../../../../shared/product-card";
import { useUserStore } from "@/stores/use-user-store";

type View = { status: "pending" | "ready" | "unavailable"; card?: ProductCard };
type Entry = { view?: View; expires: number; revision:number; request?: Promise<View>; listeners: Set<(card:ProductCard)=>void> };
const cards = new Map<string,Entry>();

export function observeProductCard(owner:string,url:string,update:(card:ProductCard)=>void) {
    const key=JSON.stringify([owner,url]);
    let entry=cards.get(key);
    if(!entry){
        for(const [id,item] of cards) if(!item.listeners.size&&!item.request && (item.expires<Date.now() || cards.size>=128)) cards.delete(id);
        entry={expires:0,revision:0,listeners:new Set()};cards.set(key,entry);
    }
    const shared=entry;
    shared.listeners.add(update);
    const publish=(view:View)=>{
        if(useUserStore.getState().user?.id!==owner)return;
        shared.revision++;
        shared.view=view;
        shared.expires=Date.now()+(view.status==="ready"?300_000:30_000);
        if(view.status==="ready"&&view.card?.version===2&&view.card.items.length)
            for(const listener of shared.listeners)listener(view.card);
    };
    const read=async()=>{
        if(useUserStore.getState().user?.id!==owner)throw new Error("账号已切换");
        if(shared.view && shared.expires>Date.now() && shared.view.status!=="pending"){
            if(shared.view.card)update(shared.view.card);
            return shared.view;
        }
        if(!shared.request){
            const method=shared.view?.status==="pending"&&shared.expires>Date.now()?"GET":"POST",revision=shared.revision;
            shared.request=fetch(url,{method,credentials:"same-origin",headers:{"X-Canvas-Owner-Id":owner},cache:"no-store"})
                .then(async r=>{
                    if(!r.ok)throw new Error("产品卡暂不可用");
                    const view=await r.json() as View;
                    if(shared.revision===revision)publish(view);return shared.view??view;
                }).catch(()=>{const view={status:"pending" as const};if(shared.revision===revision)publish(view);return shared.view??view;})
                .finally(()=>{shared.request=undefined;});
        }
        return shared.request;
    };
    return {read,publish,stop:()=>{shared.listeners.delete(update);}};
}
