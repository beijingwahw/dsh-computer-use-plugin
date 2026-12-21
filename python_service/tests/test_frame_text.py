import asyncio
import io
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from PIL import Image, ImageDraw
from pydantic import ValidationError

from dsh_physical import routes
from dsh_physical.config import ScreenshotConfig
from dsh_physical.errors import PhysicalError
from dsh_physical.frame_text import Recheck, locate
from dsh_physical.screen import ScreenCapture
from dsh_physical.ui_tree import L2OCRBackend, UIElement


def word(name, x, y, score=.86, width=80, height=20, size=(1000, 800)):
    return UIElement(name=name, source="L2-ocr", role="text", score=score, rect=dict(
        x=x/size[0], y=y/size[1], width=width/size[0], height=height/size[1]))


class ChooseText(unittest.TestCase):
    view = (10, 20, 1010, 820)
    label = word("Open", 820, 200)
    owner = word("Harbor", 35, 196)

    def test_whole_label_unicode_and_crop_offset(self):
        phrase = "Café  01 / 新版  " + "X"*22
        items = [self.label, word(phrase, 64, 180), word("OPEN", 820, 80)]
        result = locate(items, self.view, "OPEN", "Cafe\u0301 01 / 新版 " + "x"*22)
        self.assertEqual(result.target.point, (870, 230))
        self.assertFalse(result.checks)
        self.assertEqual(locate(items, self.view, "Open", phrase[:20]), "owner_missing")
        self.assertEqual(locate(items, self.view, "Open", phrase.replace("01","1")), "owner_missing")
        self.assertEqual(locate(items, self.view, "Open", None), "target_ambiguous")
        self.assertEqual(locate(items, self.view, phrase, None).target.point, (114, 210))
        self.assertEqual(locate(items, self.view, "open", "OPEN"), "invalid_query")

    def test_ambiguity_includes_weak_words_and_adjacent_rows(self):
        def lookup(*items):
            return locate([self.owner, *items], self.view, "Open", "harbor")
        self.assertEqual(lookup(self.label, word("Harbor", 65, 280, .51)), "owner_ambiguous")
        self.assertEqual(lookup(self.label, word("OPEN", 630, 198, .54)), "target_ambiguous")
        self.assertEqual(lookup(word("Open", 620, 250)), "target_missing")
        self.assertEqual(lookup(word("Open", 55, 205)), "uncertain")
        self.assertEqual(lookup(word("Open", 500, 220), word("South", 36, 221)), "uncertain")
        self.assertEqual(lookup(word("Open", 500, 220), word("Port", 75, 219, width=40)), "uncertain")
        self.assertEqual(lookup(word("Open", 500, 220), word("Far", 36, 290)).target.point, (550, 250))

    def test_unmeasured_and_invalid_evidence(self):
        for score in (float("nan"), None, True, .59, 1.1):
            self.assertEqual(locate([word("Open", 30, 80, score)],self.view,"Open",None), "uncertain")
        for x in (float("inf"), -1, 980, float("nan")):
            self.assertEqual(locate([word("Open", x, 180)],self.view,"Open",None), "uncertain")

    def test_check_overlap_and_ambiguity_inside_local_crop(self):
        local = Recheck("open",(220,120,300,140),.65)
        crop = local.crop(self.view)
        self.assertEqual(crop, (180,100,340,160))
        def match(x=41,y=20,score=.78):
            return word("Open",x,y,score,size=(160,60))
        self.assertTrue(local.agrees([match(),match(y=0)],crop))
        self.assertFalse(local.agrees([match(),match(y=1)],crop))
        self.assertFalse(local.agrees([match(x=72)],crop))
        self.assertFalse(local.agrees([match(score=.65)],crop))
        stronger = Recheck("open", local.box, .75)
        self.assertTrue(stronger.agrees([match(score=.65)],crop))
        self.assertFalse(stronger.agrees([match(score=.59)],crop))
        self.assertFalse(stronger.agrees([match(x=52,score=.65)],crop))
        self.assertFalse(local.agrees([match(y=40)],crop))
        self.assertEqual(len(locate([word("Open",30,80,.64)],self.view,"open",None).checks),1)


class FrameText(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.screen = ScreenCapture(ScreenshotConfig(transport="base64"))
        self.image = Image.new("RGB",(1000,800),"white")
        draw = ImageDraw.Draw(self.image)
        draw.text((60,205), "Harbor",fill="black")
        draw.text((828,205), "Open",fill="black")
        self.capture = self.screen._capture_image = Mock(return_value=self.image)
        self.words = [word("Harbor",35,196), word("Open",820,200)]
        self.read = AsyncMock(return_value=(self.words,None))
        ctrl = patch.dict(routes._controllers,screen=self.screen,funnel=SimpleNamespace(l2=SimpleNamespace(extract=self.read)))
        ctrl.start()
        self.addCleanup(ctrl.stop)
        self.token = await self.snap()

    async def snap(self, **options):
        _, info = await self.screen.capture(keep_evidence=True,keep_frame=True,**options)
        return info["click_frame"]

    async def lookup(self, **kwargs):
        query = dict(click_frame=self.token,row_label="Harbor",keyword="Open")
        query.update(kwargs)
        return await routes.frame_text(routes.FrameTextRequest(**query))

    async def check(self, key, x=860, **opts):
        return await self.screen.check_click_frame(key, x, 210, (1000,800), **opts)

    async def denied(self, *args, **kwargs):
        with self.assertRaises(PhysicalError) as raised:
            await self.check(*args, **kwargs)
        self.assertEqual(raised.exception.delivery,"not_sent")

    async def test_target_uses_raw_crop_and_returns_no_text(self):
        self.token = await self.snap(region=dict(x=.2,y=.25,width=.5,height=.5),
                                     format="jpeg",overlay={"grid_divisions":8},upscale=2)
        self.read.return_value = ([word("Open",820,200)],None)
        response = await self.lookup(row_label=None)
        self.assertEqual(response["data"]["view"], [200,200,700,600])
        self.assertEqual(response["data"]["point"], [630,305])
        self.assertNotIn("Open",str(response))
        self.assertTrue(self.read.call_args.kwargs["full_labels"])
        with Image.open(io.BytesIO(self.read.call_args.args[0])) as img:
            self.assertEqual(img.format,"PNG")
            self.assertEqual(img.size,(500,400))
            self.assertEqual(img.getextrema(),((255,255),)*3)
        self.assertEqual(self.capture.call_count,2)

    async def test_binding_rejects_other_pixel_raw_frame_and_reuse(self):
        key=(await self.lookup())["data"]["target_frame"]
        await self.denied(key,861)
        await self.denied(key,ordinary=False)
        await self.denied(self.token)
        await self.check(key)
        await self.denied(key)

    async def test_two_inflight_checks_only_one_can_consume_key(self):
        key=(await self.lookup())["data"]["target_frame"]
        results=await asyncio.gather(self.check(key),self.check(key),return_exceptions=True)
        self.assertEqual(results.count(None),1)
        self.assertEqual(sum(isinstance(r,PhysicalError) for r in results),1)

    async def test_distant_owner_change_is_checked_even_when_visual_guard_passes(self):
        key=(await self.lookup())["data"]["target_frame"]
        self.image.putpixel((45,203),(255,225,255))
        with patch("dsh_physical.screen.click_change",return_value=None):
            await self.denied(key)
        self.image.putpixel((45,203),(255,255,255))
        await self.denied(key)

    async def test_failed_lookup_revokes_previous_match(self):
        key=(await self.lookup())["data"]["target_frame"]
        self.read.return_value=([], "ocr timed out")
        response=await self.lookup()
        self.assertEqual(response["error"]["kind"],"action_timeout")
        await self.denied(key)
        await self.denied(self.token)
        self.read.return_value=([],None)
        miss=(await self.lookup())["data"]
        self.assertEqual(miss["status"],"owner_missing")
        self.assertNotIn("point",miss)

    async def test_late_query_and_eviction_cannot_publish(self):
        fid, _, _, revision=self.screen.text_view(self.token)
        key=(await self.lookup())["data"]["target_frame"]
        with self.assertRaises(PhysicalError):
            self.screen.publish_text_target(self.token,fid,revision,None)
        await self.check(key)
        self.screen.MAX_CACHED_FRAMES=1
        async def evict(*args, **kwargs):
            await self.snap()
            return self.words,None
        self.read.side_effect=evict
        self.assertEqual((await self.lookup())["status"],"failure")
        self.assertFalse(self.screen._text_targets)
        self.assertFalse(self.screen._text_queries)

    async def test_zoom_vote_cannot_move_original_point_or_override_ambiguity(self):
        self.words[1].score=.72
        local=word("OPEN",41,20,.8,size=(160,60))
        self.read.side_effect=[(self.words,None),([local],None)]
        response=await self.lookup()
        self.assertEqual(response["data"]["point"],[860,210])
        self.assertEqual(self.read.await_count,2)
        self.assertLessEqual(self.read.call_args_list[1].kwargs["timeout_s"],self.read.call_args_list[0].kwargs["timeout_s"])
        self.read.side_effect=[(self.words,None),([],None)]
        self.assertEqual((await self.lookup())["data"]["status"],"uncertain")

    async def test_private_long_label_preserves_legacy_wire_cap(self):
        ocr=L2OCRBackend("rapidocr", ["en"])
        label="Item reference abcdefghij 007"
        ocr._engine=Mock(return_value=([([[10,10],[90,10],[90,30],[10,30]],label,"0.89")],None))
        _, data, _, _=self.screen.text_view(self.token)
        public, _=await ocr.extract(data)
        private, _=await ocr.extract(data,full_labels=True)
        self.assertEqual(public[0].name,label[:20])
        self.assertEqual(private[0].name,label)
        self.assertEqual(private[0].to_dict(),public[0].to_dict())

    async def test_invalid_request_and_bad_dimensions(self):
        for field in (dict(click_frame="invalid"),dict(keyword=""),dict(keyword="x"*121),dict(row_label=3),dict(x=.4)):
            args=dict(click_frame=self.token,keyword="Open")
            args.update(field)
            with self.assertRaises(ValidationError):
                routes.FrameTextRequest(**args)
        with self.assertRaises(PhysicalError):
            routes._visible_text_image(b"", (0,0,1,6500))

    async def test_card_is_an_explicit_scope_with_unique_controls(self):
        from dsh_physical.frame_text import in_card, Candidate
        image = Image.new("RGB", (650,370), "white")
        draw = ImageDraw.Draw(image)
        for x in (80,340):
            draw.rounded_rectangle((x,95,x+230,270),radius=9,fill="#eeeeee",outline="#999999")
            for offset in (15,94):
                draw.rounded_rectangle((x+offset,210,x+offset+66,238),radius=4,outline="black")
        buf = io.BytesIO()
        image.save(buf,format="PNG")
        data = buf.getvalue()
        view = (60,75,590,295)
        header = word("Amber Project", 35,35,width=129,size=(530,220))
        neighbor = word("Open",305,142,width=45,size=(530,220))
        labels = [header,neighbor]
        def read(words, title="Amber Project"):
            return Mock(return_value=([(title,.86)]+[(name,.74) for name in words],.01))
        def match(controls, elements=labels):
            return in_card(data,view,elements,"Open","Amber Project",read(controls))
        valid=["Open","Open","View","View"]
        located=match(valid)
        self.assertIsInstance(located,Candidate)
        target=located.target
        self.assertTrue(95<target.point[0]<161 and 210<target.point[1]<238)
        self.assertEqual(match(valid,labels+[header]),"owner_ambiguous")
        header.score=.68
        for repeat, accepted in [(("Amber Project",.79),True),(("Amber Project",.69),False),(("Amber",.91),False)]:
            engine=read(valid)
            engine.side_effect=[engine.return_value,([("Amber Project",.76)],.01),([repeat],.01)]
            result=in_card(data,view,labels,"Open","Amber Project",engine)
            self.assertEqual(isinstance(result,Candidate),accepted)
        header.score=.59
        self.assertEqual(match(valid),"uncertain")
        header.score=.86
        self.assertEqual(match(["Open"]*4),"target_ambiguous")
        self.assertEqual(match(["0pen","Open","View","View"]),"uncertain")
        self.assertEqual(match(["View"]*4),"target_missing")
        self.assertEqual(in_card(data,view,labels,"Open","Amber",read(valid)),"owner_missing")
        self.assertEqual(in_card(data,view,labels,"Open","Amber Project",None),"uncertain")
        self.assertEqual(in_card(data,view,labels,"Open","Amber Project",read(valid,"Other")),"uncertain")
        other=image.copy()
        other.putpixel((400,199),(0,0,0))
        self.assertTrue(target.unchanged(image,other))
        other.putpixel((target.card[0],170),(255,0,0))
        self.assertFalse(target.unchanged(image,other))

    async def test_fast_read_never_creates_a_point_on_its_own(self):
        self.words[1].score=.74
        recognizer=Mock(return_value=([("Open",.81),("open",.72)],.02))
        routes._controllers["funnel"].l2._engine=SimpleNamespace(text_recognizer=recognizer)
        result=await self.lookup()
        self.assertEqual(result["data"]["point"],[860,210])
        self.read.assert_awaited_once()
        recognizer.assert_called_once()
        self.words.append(word("Open",620,200))
        miss=await self.lookup()
        self.assertEqual(miss["data"]["status"],"target_ambiguous")
        recognizer.assert_called_once()
        with self.assertRaises(ValidationError):
            routes.FrameTextRequest(click_frame=self.token, keyword="Open", row_label="A", card_label="B")
