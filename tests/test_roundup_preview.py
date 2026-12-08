import copy
import shutil
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from radar.pipeline import ROOT, dump, inputs, read, utc
from radar.review_preview import preview, stage


class RecurringPreviewTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2027, 1, 6, 3, tzinfo=timezone.utc)
        rows, sources = inputs()
        self.old = next(row for row in rows if row['id'] == 'sangaria-cocoa-2026-12')
        self.source = sources[self.old['source_id']]
        self.url = self.old['official_url']
        self.round_key = '2027-01-01/2027-01-31'
        self.fact = {'official_url':self.url, 'organizer_verified':True, 'round_key':self.round_key,
                     'round_evidence':{'kind':'period','value':self.round_key,'source_url':self.url},
                     'conditions':{'deadline':{'value':'2027-01-31','source_url':self.url}}}
        self.queue = {'items':[{'url':self.url,'roundup_evidence':self.fact}]}
        record = dict(self.old, round_id='january-giveaway', round_added_at=utc(self.now),
                      last_checked_at=utc(self.now), deadline_date='2027-01-31',
                      title_ja='隔離テスト用の次回懸賞',title_en='Synthetic January drawing')
        self.decision = {'approved_for_preview':True, 'official_evidence_checked':True, 'genre':'giveaway',
                         'round_key':self.round_key, 'replace_ended_round':self.old['id'], 'lead_url':self.url,
                         'record':record, 'source':dict(self.source, last_verification_date=utc(self.now))}
        self.registries = ([self.old], {self.source['id']:self.source}, {'quests':[], 'guides':[]})

    def test_existing_id_and_url_require_explicit_ended_round_replacement(self):
        for change in [
            {'replace_ended_round':'unrelated-old-round'}, {'round_key':None}, {'round_key':'end:2027-03-31'},
            {'official_evidence_checked':False}, {'approved_for_preview':False},
            {'record':dict(self.decision['record'], deadline_date='2027-02-15')},
            {'record':dict(self.decision['record'], round_id=self.old['id'])},
            {'record':dict(self.decision['record'], official_url='https://other.example.org/prize/')},
        ]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                stage(self.queue,{**self.decision,**change},*self.registries,self.now)
        implicit = {k:v for k,v in self.decision.items() if k != 'replace_ended_round'}
        with self.assertRaisesRegex(ValueError, 'Duplicate listing ID'):
            stage(self.queue,implicit,*self.registries,self.now)
        for field, value in [
            ('deadline_date','2027-01-12'), ('deadline_date',None), ('published_status','pending')
        ]:
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                stage(self.queue,self.decision,[dict(self.old, **{field:value})],*self.registries[1:],self.now)

    def test_only_matching_official_round_and_confirmed_deadline_can_replace(self):
        for change in [
            {'organizer_verified':False}, {'round_evidence':None}, {'conditions':{}},
            {'official_url':'https://unrelated.example.org/news/'},
            {'conditions':{'deadline':{'value':'2027-01-31', 'source_url':'https://unrelated.example.org/rules'}}},
        ]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                item = {'url':self.url, 'roundup_evidence':{**self.fact, **change}}
                stage({'items':[item]},self.decision,*self.registries,self.now)
        # Another source's existing URL still cannot be reused as additional evidence.
        others = copy.deepcopy(self.registries[1])
        others['different'] = dict(self.source, official_url='https://other.example.org/campaign/')
        source = dict(self.decision['source'],supporting_urls=['https://other.example.org/campaign/'])
        with self.assertRaisesRegex(ValueError,'Existing source'):
            stage(self.queue, dict(self.decision,source=source),self.registries[0],others,self.registries[2],self.now)

    @unittest.skipUnless(shutil.which('node'), 'Node required for end-to-end preview')
    def test_checked_replacement_renders_at_both_old_urls_in_an_isolated_preview(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)/'fixture'
            (root/'data').mkdir(parents=True)
            (root/'site').symlink_to(ROOT/'site',target_is_directory=True)
            dump(root/'data/opportunities.json',[self.old])
            dump(root/'data/sources.json',[self.source])
            dump(root/'data/editorial.json',self.registries[2])
            for filename in ['taxonomy.json', 'rss-publications.json']:
                shutil.copyfile(ROOT/'data'/filename,root/'data'/filename)
            before = (root/'data/opportunities.json').read_bytes()
            site = preview(self.queue,self.decision,Path(work)/'january-preview',self.now,root=root)
            listings = read(site/'opportunities.json')['records']
            self.assertEqual([(r['id'],r['round_id']) for r in listings], [(self.old['id'],'january-giveaway')])
            for lang in ['ja','en']:
                page = site/lang/'opportunities'/self.old['id']/'index.html'
                self.assertIn(self.decision['record']['title_'+lang],page.read_text())
            self.assertEqual((root/'data/opportunities.json').read_bytes(),before)
