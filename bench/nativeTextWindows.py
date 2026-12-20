"""UIA control test on a private desktop, separate from the headless page evaluation."""
import asyncio
import ctypes as ct
from ctypes import wintypes as w
import json
from contextlib import ExitStack
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock
from threading import Thread, Event
from unittest.mock import patch
import uuid

from dsh_physical.dpi import ensure_process_dpi_awareness
from dsh_physical.native_fields import EditTarget, inspect_fields, empty_focused_edit
from dsh_physical.ui_tree import L1TreeBackend


class EditWindow:
    """Private Win32 desktop. Never switched to, no global input or clipboard."""
    def __init__(self, unnamed=False):
        self.unnamed = unnamed

    def __enter__(self):
        self.ready = Event()
        self.worker = Thread(target=self.run, daemon=True)
        self.worker.start()
        assert self.ready.wait(5) and self.hwnd and all(self.boxes)
        return self

    def run(self):
        u = self.u = ct.WinDLL("user32", use_last_error=True)
        u.CreateDesktopW.restype = w.HANDLE
        u.SetThreadDesktop.argtypes = [w.HANDLE]
        u.CloseDesktop.argtypes = [w.HANDLE]
        self.desktop = u.CreateDesktopW("test-" + uuid.uuid4().hex, None, None, 0, 0x1ff, None)
        assert self.desktop and u.SetThreadDesktop(self.desktop)
        create = u.CreateWindowExW
        create.restype = w.HWND
        create.argtypes = [w.DWORD, w.LPCWSTR, w.LPCWSTR, w.DWORD, ct.c_int, ct.c_int, ct.c_int, ct.c_int,
                           w.HWND, w.HMENU, w.HINSTANCE, w.LPVOID]
        u.SendMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
        u.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
        self.hwnd = create(0, "#32770", "Preferences", 0x00cf0000, 8, 8, 280, 240, None, None, None, None)
        self.boxes = []
        for i, (label, extra) in enumerate([("City", 0), ("Team", 0x800), ("Code", 0x20)]):
            if i != 0 or not self.unnamed:
                create(0, "Static", label, 0x50000000, 10, 10+i*60, 90, 20, self.hwnd, None, None, None)
            self.boxes.append(create(0, "Edit", "", 0x50810080 | extra, 10, 32+i*60, 180, 24,
                                     self.hwnd, None, None, None))
            if i == 0 and self.unnamed:
                self.label = create(0, "Static", label, 0x50000000, 10, 10, 90, 20, self.hwnd, None, None, None)
        u.ShowWindow(w.HWND(self.hwnd), 4)
        u.SetFocus(w.HWND(self.boxes[0]))
        u.GetFocus.restype = w.HWND
        self.reply = Event()
        u.ChildWindowFromPoint.argtypes = [w.HWND, w.POINT]
        u.ChildWindowFromPoint.restype = w.HWND
        self.ready.set()
        msg = w.MSG()
        while u.GetMessageW(ct.byref(msg), None, 0, 0) > 0:
            if msg.message == 0x8005:
                break
            if msg.message == 0x8007:
                old = getattr(self, "button", None)
                if old:
                    assert u.DestroyWindow(w.HWND(old))
                self.button = create(0, "Button", "Continue", 0x50000000, 120, 6, 100, 24,
                                     self.hwnd, None, None, None)
                self.reply.set()
                continue
            if msg.message == 0x8006:
                if msg.wParam:
                    u.SetFocus(w.HWND(self.boxes[msg.wParam - 1]))
                self.private_focus = u.GetFocus()
                self.reply.set()
                continue
            u.DispatchMessageW(ct.byref(msg))
        u.DestroyWindow(w.HWND(self.hwnd))

    def focused(self, index=None):
        self.reply.clear()
        assert self.u.PostMessageW(self.hwnd, 0x8006, 0 if index is None else index+1, 0)
        assert self.reply.wait(2)
        return self.private_focus

    def point(self, x, y):
        point = w.POINT(x, y)
        assert self.u.ScreenToClient(w.HWND(self.hwnd), ct.byref(point))
        return self.u.ChildWindowFromPoint(self.hwnd, point)

    def set_fixture_text(self, value):
        buf = ct.create_unicode_buffer(value)
        assert self.u.SendMessageW(self.boxes[0], 0x000c, 0, ct.addressof(buf))

    def __exit__(self, *_):
        self.u.PostMessageW(self.hwnd, 0x8005, 0, 0)
        self.worker.join(3)
        assert not self.worker.is_alive()
        self.u.CloseDesktop(self.desktop)


def run():
    if sys.platform != "win32" or not __debug__:
        raise RuntimeError("Requires Windows with assertions enabled")
    ensure_process_dpi_awareness()
    import uiautomation as ua

    with EditWindow() as window:
        window_id = f"win32:{window.hwnd}"
        rows, error = asyncio.run(L1TreeBackend("auto").extract(None, (320, 320), deep=True, window_id=window_id))
        labels = [row.name for row in rows if row.role == "edit"]
        assert not error and set(labels) == {"City", "Team", "Code"}, (error, labels)
        controls = [ua.ControlFromHandle(h) for h in window.boxes]

        def target(i):
            r = controls[i].BoundingRectangle
            return EditTarget(label=["City", "Team", "Code"][i], expected="Oslo",
                              box=(r.left, r.top, r.right, r.bottom))

        # Do not query the user's cursor, foreground or focused control. Only the
        # lookup is injected. All names, values, patterns and identities come from UIA.
        def probe(i, win=window_id):
            with patch.object(ua, "ControlFromPoint", return_value=controls[i]):
                return inspect_fields(win, [target(i)], 320, 320)

        row = probe(0)["fields"][0]
        assert row["state"] == "empty"
        assert probe(1) == probe(2) == probe(0, "win32:1") == {"available": False}
        with patch.object(ua, "GetFocusedControl", return_value=controls[0]):
            def writable():
                return empty_focused_edit(window_id, row["token"], "Oslo") is not None
            assert writable() == row["focused"]
            assert empty_focused_edit(window_id, row["token"], "Other") is None
            observations = []
            for value, state in [("Oslo", "matched"), ("Oslo ", "other"), ("", "empty")]:
                window.set_fixture_text(value)
                current = probe(0)["fields"][0]
                assert current["token"] == row["token"] and current["state"] == state
                assert writable() == (state == "empty" and row["focused"])
                observations.append(state)
        return dict(controls=labels, initial_empty=True, observations=observations, identity_stable=True,
                    password_rejected=True, readonly_rejected=True, wrong_window_rejected=True,
                    has_keyboard_focus=row["focused"], isolated=True, lookup="injected private handles",
                    transport="fixture WM_SETTEXT only", physical_input=False)


WIRE = r"""
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const input = createInterface({input:process.stdin, crlfDelay:Infinity});
const reader = input[Symbol.asyncIterator]();
const send = data => process.stdout.write(JSON.stringify(data) + '\n');
globalThis.fetch = async (url, init) => {
  const req = new URL(url);
  assert.equal(req.origin,'http://127.0.0.1:1');
  send({method:init.method,path:req.pathname,body:init.body && JSON.parse(init.body)});
  const res = JSON.parse((await reader.next()).value);
  return new Response(JSON.stringify(res.data), {status:res.code,headers:{'content-type':'application/json'}});
};
const {PhysicalExecutionAdapterImpl} = await import(pathToFileURL(process.argv[1]));
const adapter = new PhysicalExecutionAdapterImpl();
adapter.configure({baseUrl:'http://127.0.0.1:1/v1', timeoutMs:4000,keyPath:'',enableAuth:false});
const windowId = process.argv[2];
"""


DRIVER = WIRE + r"""
let target = { label:'City', box:JSON.parse(process.argv[3]), expected:'Oslo' };
if (process.argv[4]) {
  const {elements,win,hits} = JSON.parse(process.argv[4]);
  const load = name => import(new URL('../autonomy/'+name+'.js', pathToFileURL(process.argv[1])));
  const {createNativeText} = await load('nativeText');
  const ui = await load('uiaPerception');
  const tree = {elements, funnel_depth:'L1', l3_invoked:false, fault:null};
  const windowRect = await ui.fieldWindowRect(tree,320,320,windowId,async()=>({windows:[win]}));
  assert.ok(windowRect);
  const result = await createNativeText('Fill the field below "City" with "Oslo"', {
    width:320, height:320, windowId, layout:'execute', budgetMs:10000, confirm:async()=>{},
    read:async()=>({elements:ui.uiaElementsFromTree(elements,320,320), windowRect,
      fieldLayout:ui.fieldLayoutFromTree(elements,320,320)}),
    hit:async(x,y)=>{
      const h = hits[[Math.round(x*320),Math.round(y*320)].join(',')];
      return {...h,controlType:h.control_type};
    },
    inspect:async(id,fields)=>{
      assert.equal(id,windowId);
      assert.equal(fields.length,1);
      assert.equal(fields[0].label,'');
      assert.deepEqual(fields[0].box,target.box);
      assert.equal(fields[0].anchor.label,'City');
      assert.equal(fields[0].anchor.side,'below');
      target = fields[0];
      const r = await adapter.inspectFields(id,fields);
      assert.ok(r.ok && r.value.available);
      return r.value;
    }
  });
  assert.ok(result && target.anchor);
}
const inspect = async state => {
  const r = await adapter.inspectFields(windowId,[target]);
  assert.ok(r.ok && r.value.available);
  assert.equal(r.value.fields[0].state,state);
  return r.value.fields[0].token;
};
const args = {expectedWindowId:windowId,verifyValue:true,expectedField:await inspect('empty'),expectedAnchor:target.anchor,text:'Oslo'};
const wrong = await adapter.typeText({...args,text:'Different'});
assert.equal(wrong.ok,false);
assert.equal(wrong.error.delivery,'not_sent');
assert.equal(await inspect('empty'),args.expectedField);
const changedFocus = await adapter.typeText(args);
assert.equal(changedFocus.ok,false);
assert.equal(changedFocus.error.delivery,'not_sent');
assert.equal(await inspect('empty'),args.expectedField);
if (target.anchor) {
  const changedLabel = await adapter.typeText(args);
  assert.equal(changedLabel.ok,false);
  assert.equal(changedLabel.error.delivery,'not_sent');
  assert.equal(await inspect('empty'),args.expectedField);
}
const typed = await adapter.typeText(args);
assert.ok(typed.ok && typed.value.value_match.available && typed.value.value_match.matched);
assert.equal(typed.value.typed_chars,4);
assert.equal(await inspect('matched'),args.expectedField);
const twice = await adapter.typeText(args);
assert.equal(twice.ok,false);
assert.equal(twice.error.delivery,'not_sent');
send({end:true});
input.close();
"""


FLOW = WIRE + r"""
process.env.DSH_FORCE_LEGACY_SYSTEM = '1';
const load = name => import(new URL('../'+name+'.js', pathToFileURL(process.argv[1])));
const {system} = await load('system');
const {createAutonomousRunTool} = await load('tools/autonomousRun');
const {createExecWorldProbe} = await load('physicalExecution/execProbe');
const backend = await load('physicalBackend');
const {default:sharp} = await import('sharp');
const frame = await sharp({create:{width:320,height:320,channels:3,background:'#eeeeee'}}).png().toBuffer();
async function rpc(op,data={}) {
  send({op,...data});
  return JSON.parse((await reader.next()).value);
}
const privateAdapter = {
  getUiTree:async opts=>{
    assert.deepEqual(opts,{source:'tree',funnelCeiling:'L1',deepL1:true,windowId});
    return {ok:true,value:{elements:await rpc('tree'),funnel_depth:'L1',fault:null,l3_invoked:false}};
  },
  getWindows:async()=>({ok:true,value:{method:'native',windows:[await rpc('inventory')]}}),
  hitTest:async({x,y})=>({ok:true,value:await rpc('hit',{x,y})})
};
backend._setAdapterForTests(privateAdapter);
for (const name of Object.keys(system)) {
  if (typeof system[name] === 'function') system[name] = () => { throw new Error('Unexpected port '+name); };
}
system.getForegroundWindowIdentity = async()=>({windowId,title:'Preferences',surface:'host:0'});
system.getScreenSize = async()=>({width:320,height:320});
system.uiaValueVerificationAvailable = ()=>true;
system.inspectFields = async(id,fields)=>{
  assert.equal(id,windowId);
  const r = await adapter.inspectFields(id,fields);
  assert.ok(r.ok);
  return r.value;
};
system.clickMouse = async(x,y,button,count,mods,size,guard)=>{
  assert.equal(button,'left');
  assert.equal(count,1);
  assert.equal(await guard(),windowId);
  assert.ok(await rpc('focusPrivate',{x,y}));
};
system.typeText = async(text,clear,surface,guard,id,verify,token,anchor)=>{
  assert.ok(!clear && !surface && verify && id===windowId && token && anchor?.side==='below');
  assert.equal(await guard(),windowId);
  const r = await adapter.typeText({expectedWindowId:id,verifyValue:verify,expectedField:token,
                                     expectedAnchor:anchor,text});
  assert.ok(r.ok);
  return r.value;
};
const tool = createAutonomousRunTool({
  autonomyNativeControl:true, autonomyNativeText:true, autonomyEnabled:true,
  autonomyMaxSteps:6, autonomyTimeBudgetSec:45, autonomyAllowTiers:'benign',
  autonomyUiaPerception:true, autonomyVlmWhenUncertain:false, autonomyW1Exec:true,
  autonomyW1FrameGate:true, enableEpistemicGate:true, enableSelfModel:false, enableProphecy:false,
  localVisionApi:'',visionApiTimeoutMs:8000
}, {capture:async()=>frame,readWords:async()=>[],probe:createExecWorldProbe(privateAdapter),
    focusedElementRect:()=>rpc('focusRect')});
for (const pass of ['preview','execute','repeat']) {
  const goal = pass==='preview' ? 'Fill "City" with "Oslo"' : 'Fill the field below "City" with "Oslo"';
  const raw = await tool.execute({goal,native_goal:pass==='preview'?'preview':'execute',windowId});
  assert.ok(!raw.includes('Oslo'));
  const r = JSON.parse(raw);
  assert.equal(r.status,'SUCCESS',raw.slice(0,500));
  const a = r.state_anchor;
  if (pass==='preview') {
    assert.ok(a.steps[0].inferred && a.steps[0].position==='below');
  } else {
    assert.equal(a.phase,'achieved');
    assert.equal(a.native_text.verified,1);
    assert.equal(a.native_text.complete,true);
  }
  assert.equal(a.native_text.writes,Number(pass==='execute'));
  assert.ok(await rpc('pass',{pass,report:a.native_text}));
}
send({end:true});
input.close();
"""


def check_bridge(release, unnamed=False, flow=False):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from dsh_physical import input as inp, routes
    from dsh_physical.config import ActionConfig
    from dsh_physical.auth import ENDPOINT_CAPABILITY
    if not __debug__:
        raise RuntimeError("Assertions required")
    assert ENDPOINT_CAPABILITY["/v1/inspect_fields"] == "ui_tree"
    assert ENDPOINT_CAPABILITY["/v1/type_field"] == "type"
    assert Path(inp.__file__).resolve().is_relative_to((release/"python_service").resolve())
    ensure_process_dpi_awareness()
    import uiautomation as ua

    app = FastAPI()
    app.include_router(routes.router)
    cfg = ActionConfig(pause_after_action_ms=0)
    ctrl = inp.InputController(cfg)
    config = SimpleNamespace(funnel=SimpleNamespace(l1_backend="uia"), actions=cfg)
    events = []
    with EditWindow(unnamed) as win, ExitStack() as stack:
        assert win.focused() == win.boxes[0]
        identity = f"win32:{win.hwnd}"
        edit = win.boxes[0]
        r = ua.ControlFromHandle(edit).BoundingRectangle
        box = [r.left, r.top, r.right, r.bottom]

        class PrivateFocus:
            # The inactive private desktop does not have global keyboard focus.
            # Only substitute its own focused control and lookup, never global input.
            def __init__(self, handle):
                assert handle in win.boxes or (unnamed and handle == win.label)
                self.edit = ua.ControlFromHandle(handle)
                self.HasKeyboardFocus = win.focused() == handle

            def __getattr__(self, name):
                return getattr(self.edit, name)

        def fixture_send(text):
            assert text == "Oslo" and not events and win.focused() == edit
            events.append(len(text))
            win.set_fixture_text(text)
            return 2 * len(text)

        stack.enter_context(patch.object(inp, "_get_pyautogui", return_value=SimpleNamespace(failSafeCheck=lambda: None)))
        stack.enter_context(patch.object(inp, "_type_unicode", side_effect=fixture_send))
        stack.enter_context(patch.object(inp, "_foreground_window_id", return_value=identity))
        stack.enter_context(patch.object(ctrl, "get_screen_size", new=AsyncMock(return_value=(320, 320))))
        stack.enter_context(patch.dict(routes._controllers, input=ctrl, config=config))
        stack.enter_context(patch.object(ua, "GetFocusedControl", side_effect=lambda: PrivateFocus(win.focused())))
        stack.enter_context(patch.object(ua, "ControlFromPoint", side_effect=lambda x, y: PrivateFocus(win.point(x, y))))
        client = stack.enter_context(TestClient(app))
        js = release/"dist/physicalExecution/adapter.js"
        cmd = ["node", "--input-type=module", "-e", FLOW if flow else DRIVER, str(js), identity, json.dumps(box)]
        if unnamed:
            from dsh_physical.window import _window_geometry_win32
            from dsh_physical.hit_test import hit_test
            rows, error = asyncio.run(L1TreeBackend("auto").extract(None, (320, 320), deep=True, window_id=identity))
            assert rows and not error
            hits = {}
            for handle in [edit, win.label]:
                r = ua.ControlFromHandle(handle).BoundingRectangle
                x, y = (r.left + r.right + 1)//2, (r.top + r.bottom + 1)//2
                h = hits[f"{x},{y}"] = hit_test(x, y)
                assert h["available"] and h.get("enabled") and h["classification"] == "text", h
            cmd.append(json.dumps(dict(elements=[row.to_dict() for row in rows], hits=hits,
                                       win=dict(window_id=identity, **_window_geometry_win32(win.hwnd)))))
        from collections import Counter
        counters = Counter()
        reports = {}
        if flow:
            assert unnamed and win.focused(1) == win.boxes[1]

        def private_op(msg):
            op = msg["op"]
            counters[op] += 1
            if op == "tree":
                snapshot, err = asyncio.run(L1TreeBackend("auto").extract(None, (320, 320), deep=True,
                                                                           window_id=identity))
                assert snapshot and not err
                return [row.to_dict() for row in snapshot]
            if op == "inventory":
                return dict(window_id=identity, **_window_geometry_win32(win.hwnd))
            if op == "hit":
                x, y = round(msg["x"]*320), round(msg["y"]*320)
                assert 0 <= x < 320 and 0 <= y < 320
                return hit_test(x, y)
            if op == "focusRect":
                rect = ua.ControlFromHandle(win.focused()).BoundingRectangle
                return dict(available=True, control_type="EditControl",
                            rect=dict(x=rect.left/320, y=rect.top/320,
                                      width=(rect.right-rect.left)/320, height=(rect.bottom-rect.top)/320))
            if op == "focusPrivate":
                assert win.point(msg["x"], msg["y"]) == edit
                assert counters[op] == 1 and win.focused(0) == edit
                return True
            if op == "pass":
                name = msg["pass"]
                assert name == ("preview", "execute", "repeat")[len(reports)]
                reports[name] = msg["report"]
                writes = int(name != "preview")
                assert len(events) == counters["focusPrivate"] == paths.count("/v1/type_field") == writes
                return True
            raise RuntimeError(op)

        paths = []
        with subprocess.Popen(cmd, text=True, encoding="utf8", stdin=subprocess.PIPE, stdout=subprocess.PIPE) as agent:
            try:
                for line in agent.stdout:
                    msg = json.loads(line)
                    if msg.get("end"):
                        break
                    if flow and "op" in msg:
                        print(json.dumps(private_op(msg)), file=agent.stdin, flush=True)
                        continue
                    path = msg["path"]
                    paths.append(path)
                    if path == "/v1/health":
                        # Advertise only the required execution capabilities. Never query host inventory.
                        reply = dict(code=200, data=dict(status="success", latency_ms=0, data=dict(
                            platform="win32", execution_features=dict(expected_window_identity=True,
                                                                     guarded_edit=True, guarded_edit_anchor=True,
                                                                     uia_value_verification=True))))
                    else:
                        assert path in ("/v1/inspect_fields", "/v1/type_field") and msg["method"] == "POST"
                        if not flow and path == "/v1/type_field":
                            # Change focus only after the Node queue sent its request.
                            index = 1 if paths.count(path) == 2 else 0
                            assert win.focused(index) == win.boxes[index]
                        change = unnamed and path == "/v1/type_field" and paths.count(path) == 3
                        if change:
                            buf = ct.create_unicode_buffer("Town")
                            assert win.u.SendMessageW(win.label, 0xc, 0, ct.addressof(buf))
                        res = client.post(path, json=msg["body"])
                        if change:
                            assert not events
                            buf = ct.create_unicode_buffer("City")
                            assert win.u.SendMessageW(win.label, 0xc, 0, ct.addressof(buf))
                        reply = dict(code=res.status_code, data=res.json())
                        assert "Oslo" not in res.text and "Different" not in res.text
                    print(json.dumps(reply), file=agent.stdin, flush=True)
            finally:
                agent.stdin.close()
                agent.wait(timeout=15)
            assert agent.returncode == 0 and msg.get("end") and events == [4]
        if flow:
            assert len(reports) == 3 and counters["inventory"] and counters["tree"] and counters["hit"]
            return dict(passes=reports, calls=dict(counters), requests=paths.count("/v1/type_field"),
                        reads=paths.count("/v1/inspect_fields"), private_writes=len(events), global_input=False,
                        mocked=["health", "foreground", "320x320 neutral frame", "private thread focus and point",
                                "SetFocus instead of click", "WM_SETTEXT instead of SendInput", "screen dimensions"])
        return {**({"anchor_rename_blocked": True, "root": rows[0].role} if unnamed else {}),
                "reads": paths.count("/v1/inspect_fields"), "requests": paths.count("/v1/type_field"),
                "private_writes": len(events), "matched": True, "changed_literal_blocked": True,
                "replay_blocked": True, "focus_drift_blocked": True, "transport": "Node fetch bridged to in-process ASGI",
                "mocked": ["health", "foreground", "point and focus scoped to private thread", "geometry", "Unicode injection"],
                "global_input": False}


if __name__ == "__main__":
    result = run()
    if len(sys.argv) >= 2:
        result["bridge"] = check_bridge(Path(sys.argv[1]).resolve())
    if sys.argv[2:] == ["--layout"]:
        result["layout"] = check_bridge(Path(sys.argv[1]).resolve(), unnamed=True)
        result["flow"] = check_bridge(Path(sys.argv[1]).resolve(), unnamed=True, flow=True)
    print(json.dumps(result))
