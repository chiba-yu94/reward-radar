# December 6 domestic discovery replay

`discovery-2026-12-06.json` contains the Japanese search leads, acquisition trace and Japanese pending items from the `discovery-candidates` artifact. The run recorded the article URL on December 6, 2026 at 02:10:16 UTC. It stored no copy of the article or the organizers’ pages. [Discovery run 47596780060](https://github.com/chiba-yu94/reward-radar/actions/runs/47596780060)

`article-2026-12-06.html` is a reduced reconstruction from the public article read on December 8. It retains all eleven campaign headings in order and their destination URLs. The original places these in a paragraph separated by line breaks and marks official links `nofollow`. The advertisement uses a dummy referral parameter. The six campaigns named in the acceptance test are a subset of these eleven. [Source article](https://note.com/cater0/n/n41e454945a4b)

`official-2026-12.json` maps each requested URL to a reduced HTML response based on the corresponding public organizer page or a linked form read on December 8. Dates, announced restrictions and form destinations come from those pages. The Sangaria alias returns the final URL reached after its permanent redirect. Forms requiring POST have no submitted response in the fixture. Keep unknown terms unknown when replaying these responses.
