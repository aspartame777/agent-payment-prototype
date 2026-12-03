const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {once} = require("node:events");
const {spawn} = require("node:child_process");
const {setTimeout:delay} = require("node:timers/promises");
const {ethers} = require("ethers");
const assert = require("node:assert/strict");
const net = require("node:net");
const http = require("node:http");
const root = path.join(__dirname,"..");
async function port() {
  const server = net.createServer().listen(0,"127.0.0.1");
  await once(server,"listening");
  const number = server.address().port;
  await new Promise(done=>server.close(done));
  return number;
}
async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),"agentpay-process-"));
  const chainPort = await port(), apiPort = await port();
  const rpc = "http://127.0.0.1:"+chainPort, base = "http://127.0.0.1:"+apiPort;
  const env = {...process.env,RPC_URL:rpc,PORT:String(apiPort),DEPLOYMENTS_PATH:path.join(temp,"deployment.json"),STATE_PATH:path.join(temp,"state.json")};
  const children = [];
  function start(file,args,childEnv = env) {
    const child = spawn(file,args,{cwd:root,env:childEnv,stdio:["ignore","ignore","inherit"]});
    children.push(child); return child;
  }
  async function waitReady(fn) {
    for (let i=0;i<100;i++) {
      try { if (await fn()) return; } catch {}
      await delay(100);
    }
    throw Error("Timed out waiting for local process");
  }
  const hardhat = path.join(root,"node_modules/.bin/hardhat");
  const send = (url,body)=>fetch(base+url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  let provider;
  let proxy;
  let lostRpcResponse = false;
  try {
    start(hardhat,["node","--hostname","127.0.0.1","--port",String(chainPort)]);
    await waitReady(async()=> (await fetch(rpc,{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"eth_chainId",params:[]})})).ok);
    assert.equal((await once(start(hardhat,["run","scripts/deploy-v1.js","--network","localhost"]),"exit"))[0],0);
    const startApi = (args = ["src/server.js"], childEnv = env) => start(process.execPath,args,childEnv);
    const ready = ()=>waitReady(async()=> (await fetch(base+"/health")).ok);
    let api = startApi(["-e",'require("./src/server").start({hooks:{beforeSettlementBroadcast:()=>process.kill(process.pid,"SIGKILL")}})']);
    await ready();
    provider = new ethers.JsonRpcProvider(rpc,31337,{cacheTimeout:-1});
    const d = JSON.parse(fs.readFileSync(env.DEPLOYMENTS_PATH));
    const principal = await provider.getSigner(1);
    const {mandate,types,domain,approve,recipients} = await (await fetch(base+"/api/v1/mandates")).json();
    await (await principal.sendTransaction(approve)).wait();
    assert.ok((await send("/api/v1/mandates",{principalIndex:1,mandate,recipients,signature:await principal.signTypedData(domain,types,mandate)})).ok);
    const token = new ethers.Contract(d.token,["function balanceOf(address) view returns (uint256)"],provider);
    const payment = new ethers.Contract(d.agentPayPayment,["function isSettled(bytes32) view returns (bool)"],provider);
    const audit = id => fetch(base+"/api/v1/audit/"+id).then(response => response.json());
    for (const scenario of ["before-broadcast","lost-rpc-response"]) {
      const quote = ()=>fetch(base+"/api/v1/resource",{headers:{"Idempotency-Key":scenario}});
      const response = await quote();
      assert.equal(response.status,402);
      const pkg = await response.json();
      const before = await token.balanceOf(principal.address);
      if (scenario === "before-broadcast") {
        const stopped = once(api,"exit");
        await assert.rejects(send("/api/v1/settle",pkg));
        await stopped;
        assert.equal(await payment.isSettled(pkg.paymentId),false);
      } else {
        const accepted = send("/api/v1/settle",pkg).catch(()=>{});
        await waitReady(()=>lostRpcResponse);
        await waitReady(()=>payment.isSettled(pkg.paymentId));
        const stopped = once(api,"exit");
        api.kill("SIGKILL");
        await stopped;
        await accepted.catch(()=>{});
      }
      const saved = JSON.parse(fs.readFileSync(env.STATE_PATH)).v1Transactions[pkg.paymentId];
      api = startApi();
      await ready();
      assert.deepEqual(await (await quote()).json(),pkg);
      const beforeRetry = await audit(pkg.paymentId);
      assert.equal(beforeRetry.status,scenario === "before-broadcast" ? "REVIEW" : "SETTLED");
      const retry = await send("/api/v1/settle",pkg);
      assert.ok(retry.ok);
      assert.equal((await retry.json()).receipt.travelRulePayloadHash,pkg.travelRulePayloadHash);
      assert.equal(before-await token.balanceOf(principal.address),2000000n);
      const trace = await audit(pkg.paymentId);
      assert.equal(trace.status,"SETTLED");
      assert.equal(trace.submission.transactionHash,saved.hash);
      assert.equal(trace.submission.outcome,"MINED");
      assert.equal(trace.messageId,pkg.messageId);
      assert.ok(trace.authorizationCheckedAt && trace.acknowledgedAt);
      console.log(scenario+": original transaction hash and evidence, one debit.");
      if (scenario === "before-broadcast") {
        const stopped = once(api,"exit");
        api.kill("SIGTERM");
        await stopped;
        proxy = http.createServer(async (req,res)=>{
          try {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const body = Buffer.concat(chunks).toString();
            const incoming = JSON.parse(body);
            const isBroadcast = [incoming].flat().some(call=>call.method === "eth_sendRawTransaction");
            const forwarded = await fetch(rpc,{method:"POST",headers:{"content-type":"application/json"},body});
            const result = await forwarded.text();
            if (isBroadcast && !lostRpcResponse) {
              lostRpcResponse = true;
              res.destroy();
              return;
            }
            res.writeHead(forwarded.status,{"content-type":"application/json"});
            res.end(result);
          } catch { res.destroy(); }
        }).listen(0,"127.0.0.1");
        await once(proxy,"listening");
        api = startApi(undefined,{...env,RPC_URL:"http://127.0.0.1:"+proxy.address().port});
        await ready();
      }
    }
  } finally {
    if (provider) provider.destroy();
    if (proxy) proxy.close();
    await Promise.all(children.filter(c=>c.exitCode===null && c.signalCode===null).map(async c=>{
      const stopped=once(c,"exit");c.kill("SIGTERM");await stopped;
    }));
    fs.rmSync(temp,{recursive:true,force:true});
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
