"""Native app-server history oracle for a restored segmented Codex session."""
import json
import queue
import subprocess
import sys
import threading

binary, session_id, cwd, expected_json = sys.argv[1:]
expected = json.loads(expected_json)
process = subprocess.Popen([binary, "app-server", "--listen", "stdio://"], cwd=cwd,
                           stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
answers = queue.Queue()


def read():
    try:
        for line in process.stdout:
            answers.put(json.loads(line))
    finally:
        answers.put(None)


threading.Thread(target=read, daemon=True).start()
sequence = 0


def rpc(method, params):
    global sequence
    sequence += 1
    process.stdin.write(json.dumps(dict(id=sequence, method=method, params=params)) + "\n")
    process.stdin.flush()
    while True:
        value = answers.get(timeout=10)
        if value is None:
            raise RuntimeError("Host exited: " + process.stderr.read()[-800:])
        if value.get("id") != sequence:
            continue
        if "error" in value:
            raise ValueError(method + ": " + json.dumps(value["error"]))
        return value["result"]


def contents(turns):
    pairs = {}
    for turn in turns:
        users = [part["text"] for item in turn["items"] if item["type"] == "userMessage"
                 for part in item["content"] if part["type"] == "text"]
        replies = [item["text"] for item in turn["items"] if item["type"] == "agentMessage"]
        assert len(users) == len(replies) == 1, (users, replies)
        pairs[users[0]] = replies[0]
    return pairs


try:
    rpc("initialize", {"clientInfo": {"name": "capsule_segmented_regression", "version": "1"},
                       "capabilities": {"experimentalApi": True}})
    for params in ({}, {"cwd": cwd}):
        assert session_id in {row["id"] for row in rpc("thread/list", params)["data"]}, "Missing sidebar entry"
    # Resuming the restored leaf projects its own segment; every inherited
    # segment must already be present for the resumed body to be complete.
    resumed = rpc("thread/resume", {"threadId": session_id})["thread"]
    assert contents(resumed["turns"]) == dict(expected), "Incomplete native thread/resume body"
    thread = rpc("thread/read", {"threadId": session_id, "includeTurns": True})["thread"]
    assert thread["id"] == session_id and thread["modelProvider"] == "vault-provider", thread.get("modelProvider")
    assert contents(thread["turns"]) == dict(expected), "Incomplete native thread/read body"
    turns, cursors = [], set()
    params = {"threadId": session_id, "limit": 1, "itemsView": "full"}
    while True:
        page = rpc("thread/turns/list", params)
        turns.extend(page["data"])
        cursor = page.get("nextCursor")
        if cursor is None:
            assert len(turns) == len(expected) and len(cursors) >= len(expected) - 1
            assert contents(turns) == dict(expected)
            break
        assert cursor not in cursors and len(cursors) <= len(expected)
        cursors.add(cursor)
        params["cursor"] = cursor
    print(json.dumps({"sidebar": True, "turns": len(expected), "pages": len(cursors) + 1,
                      "nativeHistory": "turn-pages", "resumed": True}))
finally:
    process.stdin.close()
    try:
        process.wait(timeout=3)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()