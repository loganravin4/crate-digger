import json
import os
import random
import time
import uuid
from datetime import datetime, timezone
from urllib.request import urlopen

from locust import FastHttpUser, between, events, task

MAX_FAIL_RATIO = float(os.getenv("LOAD_MAX_FAIL_RATIO", "0.01"))
MAX_P95_MS = float(os.getenv("LOAD_MAX_P95_MS", "800"))
# A judged guess may wait on a model; the browser gives up at 4.5 s
MAX_JUDGE_P95_MS = float(os.getenv("LOAD_MAX_JUDGE_P95_MS", "4500"))
# A 2015 prompt the Deezer stub can confirm, so "unsure" here means the catalog check was lost
REAL_PROMPT = os.getenv("LOAD_REAL_PROMPT", "general-c-hits-2015")
# 1 = fetch pages, deals and tails once each, as if a CDN held them; 0 = one server does everything
CDN = os.getenv("LOAD_CDN") == "1"
PACKS = ["general", "hiphop", "pop"]
JUDGE = "/api/judge"

# (seconds into the run, lost) for each real song asked about
real = []
started = time.time()


edge = {}


def today():
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


class Player(FastHttpUser):
    # Seconds between actions: a round is up to 30 s with a guess or two in it. 1,3 is the stress pace
    wait_time = between(*map(float, os.getenv("LOAD_THINK", "6,14").split(",")))

    def on_start(self):
        # One address per player, or the per-IP limit is all this measures
        self.ip = {"X-Forwarded-For": ".".join(str(random.randint(1, 254)) for _ in range(4))}
        self.start_set()

    def cached(self, url, name):
        if CDN and url in edge:
            return edge[url]
        with self.client.get(url, name=name, catch_response=True) as r:
            # Some prompts have no tail, and the route answers those with 200 and []
            if r.status_code != 200:
                r.failure(f"{name} {r.status_code}")
                return None
            edge[url] = r.text
            return r.text

    def start_set(self):
        self.device = str(uuid.uuid4())
        self.round = 0
        pack = random.choice(PACKS)
        self.cached(f"/play/{pack}", "/play/[pack]")
        deal = self.cached(f"/api/deal/{pack}?date={today()}", "/api/deal/[pack]")
        self.prompts = json.loads(deal) if deal else []
        for p in self.prompts:
            self.cached(f"/api/tail/{p['id']}", "/api/tail/[id]")

    @task(6)
    def finish_round(self):
        if self.round >= len(self.prompts):
            return self.start_set()
        p = self.prompts[self.round]
        self.round += 1
        landed = random.choice(p["answers"])["name"] if random.random() < 0.8 else None
        self.client.post("/api/guess", json={"promptId": p["id"], "device": self.device, "day": today(), "matched": landed, "misses": ["nope"]})

    @task(3)
    def miss(self):
        if not self.prompts:
            return
        p = self.prompts[min(self.round, 6)]
        # Most misses are the same few popular wrong guesses; some are one of a kind
        guess = f"Popular Miss {random.randint(1, 30)}" if random.random() < 0.8 else f"Rare Miss {uuid.uuid4().hex[:8]}"
        self.judge(p["id"], guess)

    @task(1)
    def real_song(self):
        at = time.time() - started
        verdict = self.judge(REAL_PROMPT, f"Real {random.randint(1, 300)}")
        real.append((at, verdict != "correct"))

    def judge(self, prompt_id, guess):
        with self.client.post(JUDGE, json={"promptId": prompt_id, "guess": guess}, headers=self.ip, catch_response=True) as r:
            if r.status_code != 200:
                r.failure(f"judge {r.status_code}")
                return None
            return r.json()["verdict"]


@events.test_start.add_listener
def warm_edge(environment, **_):
    # A CDN merges simultaneous first requests, so players never pile onto a cold page
    if not CDN:
        return
    urls = [u for pack in PACKS for u in (f"/play/{pack}", f"/api/deal/{pack}?date={today()}")]
    for u in urls:
        edge[u] = urlopen(environment.host + u).read().decode()
        if "/api/deal/" in u:
            urls += [f"/api/tail/{p['id']}" for p in json.loads(edge[u])]


@events.quitting.add_listener
def gate(environment, **_):
    stats = environment.stats
    total = stats.total
    slow = []
    for (name, _method), s in stats.entries.items():
        p95 = s.get_response_time_percentile(0.95) or 0
        limit = MAX_JUDGE_P95_MS if name == JUDGE else MAX_P95_MS
        if p95 > limit:
            slow.append(f"{name} p95 {p95:.0f} ms (max {limit:.0f})")
    # Zero requests means a broken test, not a healthy app
    ok = total.num_requests > 0 and total.fail_ratio <= MAX_FAIL_RATIO and not slow
    print(f"LOAD GATE {'PASS' if ok else 'FAIL'}: {total.num_requests} requests, {total.fail_ratio:.2%} failed. {'; '.join(slow)}")
    # Nothing is judged yet at the start, so the last half shows normal play
    half = (time.time() - started) / 2
    late = [lost for at, lost in real if at > half]
    print(f"REAL SONGS LOST: {sum(lost for _, lost in real)} of {len(real)}; in the last half, {sum(late)} of {len(late)}")
    environment.process_exit_code = 0 if ok else 1
