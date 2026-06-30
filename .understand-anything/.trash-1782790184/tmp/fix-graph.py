import json, sys

def fix():
    with open("/Users/xuyi/Source/JavaScript/atom/.understand-anything/intermediate/assembled-graph.json", 'r') as f:
        graph = json.load(f)

    nodes = graph['nodes']
    edges = graph['edges']
    layers = graph['layers']
    tour = graph['tour']

    node_ids = {n['id'] for n in nodes}

    # Fix 1: Missing tags
    for n in nodes:
        if 'tags' not in n or not n['tags']:
            n['tags'] = ["untagged"]

    # Fix 2: Layer references
    for l in layers:
        l['nodeIds'] = [nid for nid in l.get('nodeIds', []) if nid in node_ids]

    # Fix 3: Tour references
    for s in tour:
        s['nodeIds'] = [nid for nid in s.get('nodeIds', []) if nid in node_ids]

    # Fix 4: Assign orphans to layers
    file_types = {'file', 'config', 'document', 'service', 'pipeline', 'table', 'schema', 'resource', 'endpoint'}
    assigned = set()
    for l in layers:
        assigned.update(l.get('nodeIds', []))
    
    orphans = [n['id'] for n in nodes if n['type'] in file_types and n['id'] not in assigned]
    
    # Simple heuristic for orphans
    for orphan in orphans:
        if 'server.ts' in orphan:
            for l in layers:
                if l['name'] == 'Backend Server':
                    l['nodeIds'].append(orphan)
                    break
        elif 'vite.config.ts' in orphan:
            for l in layers:
                if l['name'] == 'Infrastructure':
                    l['nodeIds'].append(orphan)
                    break
        elif 'index.html' in orphan:
            for l in layers:
                if l['name'] == 'Application Shell':
                    l['nodeIds'].append(orphan)
                    break
        else:
            # Default to first layer or create one
            if layers:
                layers[0]['nodeIds'].append(orphan)

    with open("/Users/xuyi/Source/JavaScript/atom/.understand-anything/intermediate/assembled-graph.json", 'w') as f:
        json.dump(graph, f, indent=2)

fix()
