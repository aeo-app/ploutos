"""Read-only: shows what is stored for one customer's social calendar and reels.
Run from the backend folder, with the same environment (.env / AWS credentials) the app uses:
    python inspect_calendar.py 894ac56c-60f1-70ed-43e0-76051a4666a1
It changes nothing."""
import sys, json
sys.path.insert(0, ".")
from db.dynamo import list_aeo_content, get_aeo_state
from core.plan_limits import plan_id_of
from services.aeo_service import social_shape_ok

uid = sys.argv[1]
print("plan:", plan_id_of(uid))
for c in list_aeo_content(uid):
    if c.get("kind") != "social":
        continue
    d = c.get("data") or {}
    chans = d.get("channels") or {}
    print("\n--- social calendar | prompt:", d.get("prompt"), "| limited(free):", d.get("limited"), "| cycle:", d.get("cycle"),
          "| layout:", d.get("posters_per_week"), "| team-edited:", bool(d.get("team")), "| updated:", c.get("updated_at"))
    for ch, posts in chans.items():
        reels = [p for p in posts if p.get("kind") == "reel" or ch == "yt"]
        print(f"  {ch}: {len(posts)} posts, {len(reels)} reels")
    print("  readable now:", social_shape_ok(d, bool(d.get("limited"))))
st = get_aeo_state(uid)
ps = st.get("post_state") or {}
sched = {k: v for k, v in ps.items() if v.get("sched_at") or v.get("sched_id")}
vids = {k: v for k, v in ps.items() if v.get("vid")}
print("\npost_state entries:", len(ps), "| with a video:", len(vids), "| scheduled:", len(sched))
for k, v in list(sched.items())[:30]:
    print("  ", k, "->", v.get("sched_at"), "published" if v.get("published") else "")
