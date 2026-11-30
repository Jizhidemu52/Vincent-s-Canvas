import {App} from "antd";
import {useRef} from "react";
import {useUserStore} from "@/stores/use-user-store";
import {useCanvasGraphStore} from "@/stores/canvas/canvas-graph-store";
import {tryoutNotice} from "./tryout-notice";
import {isTryoutProduct} from "@/lib/tryout/product-node";
import type {BatchJob} from "@/lib/tryout/batch";
import type {stageTryoutBatch} from "@/lib/tryout/batch-journal";
import {flushCanvasPersistence,useCanvasStore} from "@/stores/canvas/use-canvas-store";
import type {DropColor,TryoutChip} from "./tryout-swatch";
import type {CanvasNodeData} from "@/types/canvas";

export function useTryoutBatch(drop:DropColor,writable:{current:boolean},nodesRef:{current:CanvasNodeData[]}){
    const {notification,message}=App.useApp(),preparing=useRef(false);
    const selection=useCanvasGraphStore(s=>s.selectedNodeIds),nodes=useCanvasGraphStore(s=>s.nodes);
    const products=nodes.filter(n=>selection.has(n.id)&&isTryoutProduct(n)).map(n=>n.id);
    const run=async(jobs:BatchJob[])=>{
        const owner=useUserStore.getState().user?.id,route=location.pathname;
        if(!owner||!writable.current||!jobs.length||preparing.current)return;
        preparing.current=true;
        const current=()=>useUserStore.getState().user?.id===owner&&location.pathname===route&&writable.current;
        const notice=tryoutNotice(notification,owner,current,jobs.length);
        const batch:{journal?:Awaited<ReturnType<typeof stageTryoutBatch>>}={};
        try{
            const {batchTryout} = await import("@/lib/tryout/batch");
            const outcome=await batchTryout(jobs,drop,owner,notice.canSend,fetch,async items=>{
                const {stageTryoutBatch} = await import("@/lib/tryout/batch-journal");
                batch.journal=await stageTryoutBatch(owner,items,nodesRef.current);
            });
            const journal=batch.journal;
            if(journal&&current()){
                try{
                    useCanvasStore.getState().updateProject(journal.projectId,{nodes:nodesRef.current});
                    await flushCanvasPersistence();
                    if(current())await journal.clear();
                }catch{
                    if(current())void message.warning("试款恢复记录已保留，画布暂未完成保存");
                }
            }
            await notice.finish(outcome);
        }
        catch{notice.dismiss();}
        finally{preparing.current=false;}
    };
    const apply:DropColor=async(id,chip,at)=>{
        if(products.length>1&&products.includes(id))await run(products.map(nodeId=>({nodeId,chip})));
        else await drop(id,chip,at);
    };
    const group=(id:string,chips:TryoutChip[])=>{
        const targets=products.includes(id)?products:[id];
        return run(targets.flatMap(nodeId=>chips.map(chip=>({nodeId,chip}))));
    };
    return {products,apply,group};
}
