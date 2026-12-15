#if UNITY_EDITOR
using System;
using System.Reflection;
using UnityEditor;
using UnityEngine;
using VoxelPlayground.Engine;
using VoxelPlayground.Entity;
using VoxelPlayground.Mod;

[InitializeOnLoad]
[CustomEditor(typeof(BladeTrigger)), CanEditMultipleObjects]
public sealed class ModTkBladeTriggerEditor : Editor
{
    private static readonly Vector3[] Directions = {
        Vector3.right, Vector3.left, Vector3.up, Vector3.down, Vector3.forward, Vector3.back
    };
    private VoxelVolumeInfo voxelInfo;
    private VoxelObjectProxy voxelProxy;

    static ModTkBladeTriggerEditor()
    {
        EditorApplication.delayCall += RemoveIncompatibleNewComponentHook;
    }

    private static void RemoveIncompatibleNewComponentHook()
    {
        if (typeof(BladeTrigger).GetField("configurationVersion",
            BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic) != null) return;
        var method = typeof(VoxelPlayground.ModRuntime.BladeTriggerEditorGizmos)
            .GetMethod("InitializeNewBlade", BindingFlags.Static | BindingFlags.NonPublic);
        if (method != null)
            ObjectFactory.componentWasAdded -= (Action<Component>)Delegate.CreateDelegate(typeof(Action<Component>), method);
    }

    private void OnEnable()
    {
        RemoveIncompatibleNewComponentHook();
        var blade = target as BladeTrigger;
        if (!blade) return;
        voxelProxy = blade.GetComponentInChildren<VoxelObjectProxy>(true);
        if (voxelProxy && voxelProxy.voxelFile)
            voxelInfo = VoxelVolumeLoader.Parse(VoxelVolumeLoader.Load(voxelProxy.voxelFile));
    }

    private void OnDisable()
    {
        voxelInfo?.Dispose();
        voxelInfo = null;
    }

    public static bool UsesLegacyFields(SerializedObject configuration)
    {
        var version = configuration.FindProperty("configurationVersion");
        return version != null && version.intValue == 0;
    }

    public static int SharpMask(SerializedObject configuration)
    {
        if (!UsesLegacyFields(configuration))
            return configuration.FindProperty("sharpFaces")?.intValue ?? 7;
        var old = configuration.FindProperty("enabledDirs");
        int mask = 0;
        if (old == null) return 7;
        for (int i = 0; i < Mathf.Min(6, old.arraySize); i++)
            if (old.GetArrayElementAtIndex(i).boolValue) mask |= 1 << i;
        return mask;
    }

    public override void OnInspectorGUI()
    {
        serializedObject.Update();
        using (new EditorGUI.DisabledScope(true)) DrawField("m_Script");
        if (UsesLegacyFields(serializedObject))
        {
            EditorGUILayout.HelpBox("Legacy configuration is retained. Damage mode and configuration version are separate.", MessageType.Info);
            foreach (string name in new[] { "enableStab", "damageVoxel", "attachOnLegacyCollision",
                "attachOnPenetration", "enableSliceOut", "bladeBounds", "enabledDirs",
                "sharpBandVoxels", "legacyExpansionScale", "legacyHardnessCap", "jointOverride",
                "poisonRadius", "initializeSharpVoxels", "disableColliderOnHit", "materialID" })
                DrawField(name);
        }
        else
        {
            foreach (string name in new[] { "damageMode", "attachmentMode", "bladeBounds",
                "sharpFaces", "sharpBandVoxels", "legacyExpansionScale" }) DrawField(name);
            if (serializedObject.FindProperty("damageMode")?.intValue == 0) DrawField("legacyHardnessCap");
            if (serializedObject.FindProperty("attachmentMode")?.intValue != 0)
            {
                DrawField("jointOverride");
                DrawField("poisonRadius");
            }
            if (serializedObject.FindProperty("configurationVersion") == null)
                EditorGUILayout.HelpBox("Current SDK reference fields. The mod exporter preserves configuration version 1.", MessageType.Info);
        }
        serializedObject.ApplyModifiedProperties();
    }

    private void DrawField(string name)
    {
        var property = serializedObject.FindProperty(name);
        if (property != null) EditorGUILayout.PropertyField(property, true);
    }

    public static bool IsSharpCandidate(Vector3 local, Vector3 half, float band, int mask)
    {
        if (Mathf.Abs(local.x) > half.x + band || Mathf.Abs(local.y) > half.y + band ||
            Mathf.Abs(local.z) > half.z + band) return false;
        for (int i = 0; i < 6; i++)
        {
            if ((mask & (1 << i)) == 0) continue;
            int axis = i / 2;
            float distance = half[axis] - (i % 2 == 0 ? local[axis] : -local[axis]);
            if (Mathf.Abs(distance) <= band) return true;
        }
        return false;
    }

    private void OnSceneGUI()
    {
        var blade = target as BladeTrigger;
        if (!blade || !blade.bladeBounds) return;
        var box = blade.bladeBounds.GetComponent<BoxCollider>();
        if (!box) return;
        int mask = SharpMask(serializedObject);
        using (new Handles.DrawingScope(Color.yellow, box.transform.localToWorldMatrix))
        {
            Handles.DrawWireCube(box.center, box.size);
            for (int i = 0; i < 6; i++)
            {
                if ((mask & (1 << i)) == 0) continue;
                var start = box.center + Vector3.Scale(Directions[i], box.size * 0.5f);
                Handles.DrawLine(start, start + Directions[i] * 0.1f);
            }
        }
        if (voxelInfo == null || !voxelProxy) return;
        var boxScale = box.transform.lossyScale;
        float scale = Mathf.Max(Mathf.Abs(boxScale.x), Mathf.Abs(boxScale.y), Mathf.Abs(boxScale.z));
        float band = Mathf.Max(0.0001f, blade.sharpBandVoxels *
            Mathf.Abs(voxelProxy.transform.lossyScale.x) / Mathf.Max(scale, 0.0001f));
        int drawn = 0, scanned = 0;
        using (new Handles.DrawingScope(new Color(0.1f, 0.9f, 1, 0.55f)))
        for (int z = 0; z < voxelInfo.numPoints.z && drawn < 512 && scanned < 65536; z++)
        for (int y = 0; y < voxelInfo.numPoints.y && drawn < 512 && scanned < 65536; y++)
        for (int x = 0; x < voxelInfo.numPoints.x && drawn < 512 && scanned < 65536; x++, scanned++)
        {
            var point = voxelInfo.voxelData[x + voxelInfo.numPoints.x * (y + voxelInfo.numPoints.y * z)];
            if (!point.IsSolid()) continue;
            var world = voxelProxy.transform.TransformPoint(new Vector3(x, y, z));
            if (!IsSharpCandidate(box.transform.InverseTransformPoint(world) - box.center, box.size * 0.5f, band, mask)) continue;
            Handles.CubeHandleCap(0, world, voxelProxy.transform.rotation,
                Mathf.Abs(voxelProxy.transform.lossyScale.x) * 0.5f, EventType.Repaint);
            drawn++;
        }
    }
}
#endif
