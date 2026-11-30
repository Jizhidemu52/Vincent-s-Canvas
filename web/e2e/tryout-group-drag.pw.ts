import {expect,test} from "./fixtures";
import {writeFile} from "node:fs/promises";

for(const [kind,interrupted] of [["material",false],["color",false],["material",true]] as const)test("dragging one whole "+kind+" kit preserves each request and batches the recovery write; interrupted="+interrupted,async({page,api},info)=>{
    const project="ab000000-0000-4000-8000-000000000001",asset="ab000000-0000-4000-8000-000000000002";
    const now=new Date().toISOString(),colors=Array.from({length:6},(_,i)=>({id:"c"+i,name:"样色"+i,hex:"#823B"+(32+i).toString(16)}));
    const materials=["粗针","细针"].map((name,i)=>({name,id:"p"+i,presetId:"60000000-0000-4000-8000-00000000000"+(i+1)}));
    const png=await page.evaluate(()=>{const c=document.createElement("canvas");c.width=c.height=256;const ctx=c.getContext("2d")!;ctx.fillStyle="#fff";ctx.fillRect(0,0,256,256);ctx.fillStyle="#263754";ctx.fillRect(35,35,186,186);return c.toDataURL().split(",")[1];});
    api.assetBytes.set(asset,Buffer.from(png,"base64"));
    const node={id:"source",type:"image",title:"样品",width:220,height:220,position:{x:220,y:160},metadata:{serverAssetId:asset,status:"success"}};
    const nodes=kind==="color"?[node,{...node,id:"second",position:{x:470,y:160}}]:[node];
    api.documents.set(project,{id:project,revision:1,deleted:false,updatedAt:now,document:{id:project,title:"整组拖动",createdAt:now,updatedAt:now,nodes,connections:[],groups:[],viewport:{x:0,y:0,k:1},backgroundMode:"dots",showImageInfo:false,chatSessions:[],activeChatId:null,history:{past:[],future:[]},tryoutKit:{version:1,colors,materials}}});
    const original=structuredClone(api.documents.get(project)!);
    const calls:string[][]=[];
    let fullWritesBeforePost=0;
    await page.addInitScript(()=>{
        const put=IDBObjectStore.prototype.put;
        const writes:string[]=[];
        Object.assign(window,{tryoutWrites:writes});
        IDBObjectStore.prototype.put=function(value,key){
            if(this.name==="tryout_batch_journal")writes.push("journal:"+value.placeholders.length);
            if(typeof key==="string"&&key.includes("project-documents:v1")&&typeof value==="string"&&value.includes("tryout:"))writes.push("project");
            return put.call(this,value,key);
        };
    });
    await page.route("**/api/tryout/quick/batch",async r=>{
        const owner=r.request().headers()["x-canvas-owner-id"],items=r.request().postDataJSON().items;
        calls.push(items.map((i:{color?:{hex:string};material?:{presetId:string}})=>i.color?.hex??i.material?.presetId));
        const writes=await page.evaluate(()=>(window as unknown as {tryoutWrites:string[]}).tryoutWrites);
        expect(writes.filter(w=>w.startsWith("journal:"))).toEqual(["journal:"+items.length]);
        fullWritesBeforePost=writes.filter(w=>w==="project").length;
        expect(fullWritesBeforePost).toBeLessThan(items.length);
        const tasks=items.map((item:{kind:string;requestId:string;sourceAssetId:string},i:number)=>{
            expect(item).toMatchObject({kind,sourceAssetId:asset});
            for(const key of ["fallbackHex","targetPoint","boundary","part"]) expect(item).not.toHaveProperty(key);
            const taskId="ab000000-0000-4000-8000-"+String(i+10).padStart(12,"0");
            api.tasks.set(taskId,{id:taskId,requestId:"tryout:"+owner+":"+item.requestId,userId:owner,status:"waiting",createdAt:now,resultUrls:[],failureReason:null});
            return {requestId:item.requestId,taskId,prompt:"模拟整组"};
        });
        if(!interrupted)return r.fulfill({json:{tasks}});
    });
    await page.goto("/canvas/"+project);
    if(kind==="color"){
        await page.locator('[data-node-id="source"]').first().click({position:{x:28,y:28}});
        await page.keyboard.press("Control+a");
    }
    await page.getByRole("button",{name:"试款台",exact:true}).click();
    const count=kind==="color"?colors.length*nodes.length:materials.length;
    const handle=page.getByRole("button",{name:(kind==="color"?"试整组色板":"试整组材质")+" · "+count+" 款",exact:true});
    const target=page.locator('[data-node-id="source"] img[data-canvas-image-resolution]').first();
    await expect.poll(()=>target.evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const drag=async(frac:number)=>{await handle.scrollIntoViewIfNeeded();const a=(await handle.boundingBox())!,b=(await target.boundingBox())!;
        await page.mouse.move(a.x+a.width/2,a.y+a.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width*frac,b.y+b.height*frac,{steps:12});await page.mouse.up();};
    await drag(-.35);expect(calls).toHaveLength(0);
    await drag(.5);
    await expect(page.getByRole("dialog",{name:/圈选换料部位/})).toHaveCount(0);
    await expect.poll(()=>calls).toEqual([kind==="color"?nodes.flatMap(()=>colors.map(c=>c.hex)):materials.map(m=>m.presetId)]);
    if(interrupted){
        await expect.poll(()=>api.tasks.size).toBe(count);
        await page.route("**/fixture-break",r=>r.fulfill({contentType:"text/html",body:"<title>restart fixture</title>"}));
        await page.goto("/fixture-break");
        await page.evaluate(()=>new Promise<void>((resolve,reject)=>{
            const deletion=indexedDB.deleteDatabase("wireless-canvas");
            deletion.onsuccess=()=>resolve();deletion.onerror=()=>reject(deletion.error);
        }));
        api.documents.set(project,original);
        const lookups=new Set<string>();
        await page.route("**/api/tasks/by-request/*",r=>{
            const id=decodeURIComponent(new URL(r.request().url()).pathname.split("/").at(-1)!);
            const task=[...api.tasks.values()].find(t=>t.requestId===id&&t.userId===r.request().headers()["x-canvas-owner-id"]);
            if(task)lookups.add(id);
            return r.fulfill(task?{json:{task}}:{status:404,json:{}});
        });
        await page.goto("/canvas/"+project);
        await expect.poll(()=>lookups.size).toBe(count);
        await expect.poll(()=>api.document(project)?.nodes.filter((n:any)=>n.metadata.imageTask?.taskId).length).toBe(count);
        expect(calls).toHaveLength(1);
    }else{
        await expect(page.getByText("已受理 "+count+" 款")).toBeVisible();
        const writes=await page.evaluate(()=>(window as unknown as {tryoutWrites:string[]}).tryoutWrites);
        await writeFile(info.outputPath("writes.json"),JSON.stringify({items:count,batchPosts:calls.length,fullWritesBeforePost,writes},null,2));
    }
    await page.screenshot({path:info.outputPath("group-"+kind+".png")});
});
