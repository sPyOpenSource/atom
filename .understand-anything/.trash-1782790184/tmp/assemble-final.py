import json, sys

def load_json(path):
    with open(path, 'r') as f: return json.load(f)

try:
    graph = load_json("/Users/xuyi/Source/JavaScript/atom/.understand-anything/intermediate/assembled-graph.json")
    layers = load_json("/Users/xuyi/Source/JavaScript/atom/.understand-anything/intermediate/layers.json")
    tour = load_json("/Users/xuyi/Source/JavaScript/atom/.understand-anything/intermediate/tour.json")

    # Normalize layers
    final_layers = []
    for l in layers:
        if isinstance(l, dict):
            final_layers.append({
                "id": l.get("id", f"layer:{l.get('name', 'unknown').lower().replace(' ', '-')}"),
                "name": l.get("name", "Unknown"),
                "description": l.get("description", ""),
                "nodeIds": l.get("nodeIds", l.get("nodes", []))
            })

    # Normalize tour
    final_tour = []
    for s in tour:
        if isinstance(s, dict):
            final_tour.append({
                "order": s.get("order", 0),
                "title": s.get("title", "Unknown"),
                "description": s.get("description", s.get("whyItMatters", "")),
                "nodeIds": s.get("nodeIds", s.get("nodesToInspect", []))
            })
    final_tour.sort(key=lambda x: x["order"])

    final_graph = {
        "version": "1.0.0",
        "project": {
            "name": "react-example",
            "languages": ["typescript", "json", "html", "css", "markdown", "config"],
            "frameworks": ["react", "express", "vite"],
            "description": "An AI Studio app built with React, Vite, TypeScript, Tailwind CSS, Express, and Gemini API.",
            "analyzedAt": "2026-06-30T03:27:31Z",
            "gitCommitHash": "03ae50e409e9489001f89172ec578ec0a6c0bc5d"
        },
        "nodes": graph["nodes"],
        "edges": graph["edges"],
        "layers": final_layers,
        "tour": final_tour
    }

    with open("/Users/xuyi/Source/JavaScript/atom/.understand-anything/intermediate/assembled-graph.json", 'w') as f:
        json.dump(final_graph, f, indent=2)
    print("Successfully assembled final graph.")

except Exception as e:
    print(f"Error: {e}")
    sys.exit(1)
