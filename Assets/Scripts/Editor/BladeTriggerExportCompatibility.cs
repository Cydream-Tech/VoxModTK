#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using UnityEngine;
using VoxelPlayground.Entity;
using VoxelPlayground.Mod.Serialization;

/// <summary>Preserves current blade fields when the ModTK reference stub omits the version field.</summary>
public static class BladeTriggerExportCompatibility
{
    public static int Preserve(GameObject prefab, string outputPath, SerializationContext context)
    {
        // Full runtime/newer SDK assemblies retain their own legacy migration rules.
        if (typeof(BladeTrigger).GetField("configurationVersion",
            BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic) != null)
            return 0;

        var blades = prefab.GetComponentsInChildren<BladeTrigger>(true);
        if (blades.Length == 0)
            return 0;

        var json = JObject.Parse(File.ReadAllText(outputPath));
        var nodes = Nodes((JObject)json["root"]).ToDictionary(node => node.Value<int>("id"));
        foreach (var group in blades.GroupBy(blade => blade.gameObject))
        {
            if (!context.TryGetObjectId(group.Key, out int id) || !nodes.TryGetValue(id, out var node))
                throw new InvalidOperationException("Blade export lost its native GameObject ID.");

            var components = ((JArray)node["components"]).OfType<JObject>()
                .Where(component => component.Value<string>("componentType") == "reflectedComponent" &&
                    component.Value<string>("componentTypeName")?.Split(',')[0] == typeof(BladeTrigger).FullName)
                .ToArray();
            var originals = group.ToArray();
            if (components.Length != originals.Length)
                throw new InvalidOperationException("Blade export component count changed.");

            for (int i = 0; i < originals.Length; i++)
            {
                var blade = originals[i];
                var fields = (JObject)components[i]["fields"];
                fields["configurationVersion"] = 1;
                fields["damageMode"] = (int)blade.damageMode;
                fields["attachmentMode"] = (int)blade.attachmentMode;
                fields["sharpFaces"] = (int)blade.sharpFaces;
            }
        }

        File.WriteAllText(outputPath, json.ToString(Formatting.Indented));
        return blades.Length;
    }

    private static IEnumerable<JObject> Nodes(JObject node)
    {
        yield return node;
        if (!(node["children"] is JArray children))
            yield break;
        foreach (var child in children.OfType<JObject>())
        foreach (var descendant in Nodes(child))
            yield return descendant;
    }
}
#endif
