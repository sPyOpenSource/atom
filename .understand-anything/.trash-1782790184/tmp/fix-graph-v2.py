import json, sys

def fix():
    with open("/Users/xuyi/Source/JavaScript/atom/.understand-anything/intermediate/assembled-graph.json", 'r') as f:
        graph = json.load(f)

    nodes = graph['nodes']
    layers = graph['layers']

    node_ids = {n['id'] for n in nodes}
    assigned = set()
    for l in layers:
        assigned.update(l.get('nodeIds', []))

    for n in nodes:
        nid = n['id']
        if nid in assigned: continue
        
        if n['type'] in ['endpoint', 'service'] or 'server.ts' in nid:
            for l in layers:
                if 'Backend Server' in l['name']:
                    l.setdefault('nodeIds', []).append(nid)
                    assigned.add(nid)
                    break
        elif 'vite.config.ts' in nid or n['type'] == 'config':
            for l in layers:
                if 'Infrastructure' in l['name']:
                    l.setdefault('nodeIds', []).append(nid)
                    assigned.add(nid)
                    break
        elif 'index.html' in nid or 'src/main.tsx' in nid or 'src/App.tsx' in nid:
            for l in layers:
                if 'Application Shell' in l['name']:
                    l.setdefault('nodeIds', []).append(nid)
                    assigned.add(nid)
                    break
        else:
            # Default to first layer
            if layers:
                layers[0].setdefault('nodeIds', []).append(nid)
                assigned.add(nid)

    with open("/Users/xuyi/Source/JavaScript/atom/.understand-anything/intermediate/assembled-graph.json", 'w') as f:
        json.dump(graph, f, indent=2)

fix()
