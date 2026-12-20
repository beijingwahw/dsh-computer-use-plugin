"""Compare native UIA identities across equal Win32 controls on a private desktop."""
import asyncio
import json
import sys
import subprocess
from time import perf_counter_ns
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from dsh_physical import input as inputs, routes

from nativeTextWindows import EditWindow, WIRE
from dsh_physical.control_identity import verify_click_area
from dsh_physical.dpi import ensure_process_dpi_awareness
from dsh_physical.hit_test import hit_test
from dsh_physical.ui_tree import L1TreeBackend, _uia_comtypes_snapshot, _uia_uiautomation_snapshot


BRIDGE = WIRE + r"""
process.env.DSH_FORCE_LEGACY_SYSTEM = '1';
const load = name => import(new URL('../'+name+'.js', pathToFileURL(process.argv[1])));
const {system} = await load('system');
const {createAutonomousRunTool} = await load('tools/autonomousRun');
const {createExecWorldProbe} = await load('physicalExecution/execProbe');
const {fieldWindowRect,uiaElementsFromTree} = await load('autonomy/uiaPerception');
const {default:sharp} = await import('sharp');
const frame = await sharp({create:{width:320,height:320,channels:3,background:'#eee'}}).png().toBuffer();
async function rpc(op,data={}) {
  send({op,...data});
  return JSON.parse((await reader.next()).value);
}
for (const key of Object.keys(system)) {
  if (typeof system[key] === 'function') system[key] = () => { throw new Error('Unexpected port '+key); };
}
system.getScreenSize = async()=>({width:320,height:320});
system.getForegroundWindowIdentity = async()=>({windowId,title:'Preferences',surface:'host:0'});
const tool = createAutonomousRunTool({
  autonomyEnabled:true, autonomyNativeControl:true, autonomyRequireControlIdentity:true,
  autonomyMaxSteps:2, autonomyTimeBudgetSec:30, autonomyAllowTiers:'benign,sensitive',
  autonomyUiaPerception:true, autonomyVlmWhenUncertain:false, autonomyW1Exec:true,
  autonomyW1FrameGate:true, enableEpistemicGate:true, enableSelfModel:false, enableProphecy:false,
  localVisionApi:'',visionApiTimeoutMs:8000
}, {
  capture:async()=>frame,readWords:async()=>[],focusedElementRect:async()=>null,
  probe:createExecWorldProbe(adapter),
  uiaElements:async({width,height})=>{
    const elements=await rpc('tree');
    const windowRect=await fieldWindowRect({elements,funnel_depth:'L1',fault:null,l3_invoked:false},width,height,windowId,async()=>({windows:[await rpc('inventory')]}));
    assert.ok(windowRect);
    return {elements:uiaElementsFromTree(elements,width,height),
      disabledControls:uiaElementsFromTree(elements,width,height,true),windowRect};
  }
});
for (const phase of ['queue','service','stable']) {
  assert.ok(await rpc('start',{phase}));
  let issued = 0;
  system.clickMouse=async(x,y,button,count,mods,size,guard,token)=>{
    assert.ok(token && count===1 && button==='left' && !mods);
    assert.ok(await rpc('queued'));
    assert.equal(await guard(),windowId);
    issued++;
    const result=await adapter.clickMouse({x:x/size.width,y:y/size.height,button,
      expectedWindowId:windowId,expectedControlToken:token});
    if (!result.ok) {
      assert.equal(result.error.delivery,'not_sent');
      throw new Error('no input');
    }
  };
  const result=JSON.parse(await tool.execute({goal:'Click button "Continue"',windowId,native_goal:'execute'}));
  assert.equal(issued,phase==='queue'?0:1,JSON.stringify(result));
  assert.ok(await rpc('finish',{issued, summary:result.action}));
}
send({end:true});
input.close();
"""


def bridge(release, win, replace, point):
    from dsh_physical.window import _window_geometry_win32
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    import uiautomation as ua

    assert Path(inputs.__file__).resolve().is_relative_to(release / "python_service")
    sink = Mock()
    ctrl = inputs.InputController(inputs.ActionConfig(pause_after_action_ms=0))
    ctrl._screen_size = (320, 320)
    config = SimpleNamespace(funnel=SimpleNamespace(l1_backend="uia"), actions=ctrl.cfg)
    foreground = f"win32:{win.hwnd}"
    app = FastAPI()
    app.include_router(routes.router)
    cmd = ["node", "--input-type=module", "-e", BRIDGE, str(release/"dist/physicalExecution/adapter.js"), foreground]
    report = {}
    phase = None
    with (patch.dict(routes._controllers, input=ctrl, config=config),
          patch.object(ctrl, "get_screen_size", AsyncMock(return_value=(320, 320))),
          patch.object(inputs, "_foreground_window_id", return_value=foreground),
          patch.object(inputs, "_get_pyautogui", return_value=sink),
          patch.object(ua, "ControlFromPoint", side_effect=point),
          TestClient(app) as client,
          subprocess.Popen(cmd, text=True, encoding="utf8", stdin=subprocess.PIPE, stdout=subprocess.PIPE) as agent):
        try:
            for line in agent.stdout:
                msg = json.loads(line)
                if msg.get("end"):
                    break
                op = msg.get("op")
                reply = True
                if op == "start":
                    phase = msg["phase"]
                    report[phase] = dict(trees=0, hits=0, queued=0, requests=0)
                    stats = report[phase]
                    sink.reset_mock()
                elif op == "tree":
                    rows, err = asyncio.run(L1TreeBackend("auto").extract(None, (320, 320), deep=True, window_id=foreground))
                    assert not err
                    reply = [row.to_dict() for row in rows]
                    stats["trees"] += 1
                elif op == "inventory":
                    reply = dict(window_id=foreground, **_window_geometry_win32(win.hwnd))
                elif op == "queued":
                    stats["queued"] += 1
                    if phase == "queue":
                        replace()
                elif op == "finish":
                    stats["mock_writes"] = sink.click.call_count
                    assert stats["mock_writes"] == int(phase == "stable"), stats
                    assert stats["queued"] == 1 and stats["requests"] == msg["issued"] and stats["hits"] >= 2, (stats, msg)
                elif msg["path"] == "/v1/health":
                    reply = dict(code=200, data=dict(status="success", latency_ms=0, data=dict(
                        platform="win32", execution_features=dict(expected_window_identity=True, expected_control_identity=True))))
                else:
                    path = msg["path"]
                    assert msg["method"] == "POST" and path in ("/v1/hit_test", "/v1/click_mouse")
                    if path == "/v1/click_mouse":
                        stats["requests"] += 1
                        assert msg["body"]["expected_window_id"] == foreground and msg["body"]["expected_control_token"]
                        if phase == "service":
                            replace()
                    else:
                        stats["hits"] += 1
                    response = client.post(path, json=msg["body"])
                    if path == "/v1/click_mouse":
                        payload = response.json()
                        if phase == "stable":
                            assert payload["status"] == "success"
                        else:
                            assert phase == "service" and payload["status"] == "failure"
                            assert payload["error"]["delivery"] == "not_sent"
                            assert "control identity" in payload["error"]["detail"]
                            stats["delivery"] = "not_sent"
                    reply = dict(code=response.status_code, data=response.json())
                print(json.dumps(reply), file=agent.stdin, flush=True)
        finally:
            agent.stdin.close()
            agent.wait(timeout=15)
        assert agent.returncode == 0 and msg.get("end") and len(report) == 3
    return report


def run():
    if sys.platform != "win32" or not __debug__:
        raise RuntimeError("Requires Windows with assertions enabled")
    ensure_process_dpi_awareness()
    import uiautomation as ua
    with EditWindow() as win:
        def replace():
            win.reply.clear()
            assert win.u.PostMessageW(win.hwnd, 0x8007, 0, 0)
            assert win.reply.wait(3) and win.button

        def read():
            rows, error = asyncio.run(L1TreeBackend("auto").extract(
                None, (320, 320), deep=True, window_id=f"win32:{win.hwnd}"))
            assert not error
            button, = [row.to_dict() for row in rows if row.role == "button" and row.name == "Continue"]
            token = button.pop("control_token")
            assert len(token) == 64
            for snapshot in (_uia_comtypes_snapshot, _uia_uiautomation_snapshot):
                nodes, _ = snapshot((320, 320), window_hwnd=win.hwnd)
                node, = [n for n in nodes if n["role"] == "button" and n["name"] == "Continue"]
                assert node["control_token"] == token
            return button, token

        replace()
        button, token = read()
        assert read() == (button, token)
        rect = ua.ControlFromHandle(win.button).BoundingRectangle
        x, y = (rect.left + rect.right) // 2, (rect.top + rect.bottom) // 2

        def private_point(px, py):
            return ua.ControlFromHandle(win.point(px, py))

        # Route point lookup to the isolated window only. All real UIA IDs,
        # names, roles, rectangles and enabled properties come from Windows.
        with patch.object(ua, "ControlFromPoint", side_effect=private_point):
            assert hit_test(x, y)["control_token"] == token
            assert verify_click_area(x, y, token)
            replace()
            other, replacement = read()
            assert button == other and token != replacement
            assert not verify_click_area(x, y, token)
            assert verify_click_area(x, y, replacement)

            # Isolate the marginal read cost on the same private control.
            # Interleave the order. No HTTP, input or thread-pool scheduling.
            samples = {"center": [], "five": []}
            for i in range(32):
                for key in (("center", "five") if i % 2 else ("five", "center")):
                    start = perf_counter_ns()
                    if key == "center":
                        assert hit_test(x, y)["control_token"] == replacement
                    else:
                        assert verify_click_area(x, y, replacement)
                    samples[key].append(round((perf_counter_ns() - start) / 1_000_000, 3))

            async def exercise_route():
                # Keep the real request model, I/O lock and UIA read executor.
                # Mock only the desktop context and the final input sink.
                sink = Mock()
                ctrl = inputs.InputController(inputs.ActionConfig(pause_after_action_ms=0))
                ctrl._screen_size = (320, 320)
                config = SimpleNamespace(funnel=SimpleNamespace(l1_backend="uia"))
                foreground = f"win32:{win.hwnd}"

                def request(value):
                    return routes.ClickRequest(x=x / 320, y=y / 320, expected_control_token=value,
                                               expected_window_id=foreground)

                with (patch.dict(routes._controllers, input=ctrl, config=config),
                      patch.object(ctrl, "get_screen_size", AsyncMock(return_value=(320, 320))),
                      patch.object(inputs, "_foreground_window_id", return_value=foreground),
                      patch.object(inputs, "_get_pyautogui", return_value=sink)):
                    try:
                        await routes._click_mouse(request(token))
                    except inputs.PhysicalError as exc:
                        assert exc.delivery == "not_sent"
                    else:
                        raise AssertionError("stale dispatch")
                    sink.click.assert_not_called()
                    await routes._click_mouse(request(replacement))
                    sink.click.assert_called_once_with(x, y, button="left", _pause=False)
            asyncio.run(exercise_route())
            with patch.object(ua, "ControlFromPoint", side_effect=lambda px, py:
                              ua.ControlFromHandle(win.boxes[0]) if px == x+3 else private_point(px, py)):
                assert not verify_click_area(x, y, replacement)
        flow = bridge(Path(sys.argv[1]).resolve(), win, replace, private_point) if len(sys.argv) == 2 else None
        return dict(flow=flow, read_ms=samples, same_rect_and_name=True, identical_across_providers=True, old_rejected=True,
                    fresh_accepted=True, simulated_flank_rejected=True, route_mock_writes=1, global_input_events=0)


if __name__ == "__main__":
    print(json.dumps(run()))
