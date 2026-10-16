#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;

// Asset references, built-in source copying, output paths, and filename helpers.
public partial class TeardownSceneModImporterWindow
{
    private const string DefaultDependencyFolderName = "TeardownSources";
    private const string BuiltInAssetFolderName = "built-in";
    private const string DefaultTeardownBuiltInRootPath = @"C:\Program Files (x86)\Steam\steamapps\common\Teardown\data\built-in";

    private static string ResolveTextureAssetReference(
        string imageRef,
        string currentXmlPath,
        string teardownModRootPath,
        string teardownBuiltInRootPath)
    {
        var imagePath = ResolveAssetReference(imageRef, currentXmlPath, teardownModRootPath, teardownBuiltInRootPath, "");
        if (!string.IsNullOrWhiteSpace(imagePath) && File.Exists(ToAbsolutePath(imagePath)))
            return imagePath;

        if (!string.IsNullOrWhiteSpace(imageRef) && string.IsNullOrWhiteSpace(Path.GetExtension(imageRef)))
        {
            imagePath = ResolveAssetReference(imageRef, currentXmlPath, teardownModRootPath, teardownBuiltInRootPath, ".png");
            if (!string.IsNullOrWhiteSpace(imagePath) && File.Exists(ToAbsolutePath(imagePath)))
                return imagePath;
        }

        return imagePath;
    }

    private static string FormatColorForAssetPath(Color32 color)
    {
        return color.r.ToString("X2", CultureInfo.InvariantCulture) +
               color.g.ToString("X2", CultureInfo.InvariantCulture) +
               color.b.ToString("X2", CultureInfo.InvariantCulture) +
               color.a.ToString("X2", CultureInfo.InvariantCulture);
    }

    private static string StableHexHash(string value)
    {
        unchecked
        {
            const ulong offset = 14695981039346656037UL;
            const ulong prime = 1099511628211UL;
            var hash = offset;
            foreach (var character in value ?? "")
            {
                hash ^= character;
                hash *= prime;
            }

            return hash.ToString("X16", CultureInfo.InvariantCulture);
        }
    }

    private static string FormatVector3Int(Vector3Int value)
    {
        return value.x + "x" + value.y + "x" + value.z;
    }

    private static bool IsXmlAssetPath(string path)
    {
        return !string.IsNullOrWhiteSpace(path) &&
               NormalizeAssetPath(path).StartsWith("Assets/", StringComparison.Ordinal) &&
               path.EndsWith(".xml", StringComparison.OrdinalIgnoreCase);
    }

    private static string GetDefaultOutputPrefabPath(string xmlAssetPath)
    {
        xmlAssetPath = NormalizeAssetPath(xmlAssetPath);
        var modRoot = FindModRoot(xmlAssetPath);
        var prefabFolder = string.IsNullOrWhiteSpace(modRoot)
            ? Path.GetDirectoryName(xmlAssetPath)
            : CombineAssetPath(modRoot, "Prefab");

        return CombineAssetPath(prefabFolder, Path.GetFileNameWithoutExtension(xmlAssetPath) + ".prefab");
    }

    private static string GetDefaultDependencyDataFolderPath(string xmlAssetPath)
    {
        var modRoot = FindModRoot(xmlAssetPath);
        return CombineAssetPath(CombineAssetPath(modRoot, "Data"), DefaultDependencyFolderName);
    }

    private static string GetDefaultDependencyPrefabFolderPath(string xmlAssetPath)
    {
        var modRoot = FindModRoot(xmlAssetPath);
        return CombineAssetPath(CombineAssetPath(modRoot, "Prefab"), DefaultDependencyFolderName);
    }

    private static string InferTeardownModRoot(string xmlAssetPath, string modRoot)
    {
        xmlAssetPath = NormalizeAssetPath(xmlAssetPath);
        modRoot = NormalizeAssetPath(modRoot);

        var sourcePrefix = CombineAssetPath(modRoot, "source") + "/";
        if (xmlAssetPath.StartsWith(sourcePrefix, StringComparison.OrdinalIgnoreCase))
        {
            var relative = xmlAssetPath.Substring(sourcePrefix.Length);
            var parts = relative.Split(new[] { '/' }, StringSplitOptions.RemoveEmptyEntries);
            if (parts.Length > 1)
                return CombineAssetPath(sourcePrefix.TrimEnd('/'), parts[0]);
        }

        return NormalizeAssetPath(Path.GetDirectoryName(xmlAssetPath));
    }

    private static string FindModRoot(string assetPath)
    {
        var parts = NormalizeAssetPath(assetPath).Split('/');
        for (var i = 0; i < parts.Length - 1; i++)
        {
            if ((parts[i] == "Mod" || parts[i] == "Samples") && i + 1 < parts.Length)
                return string.Join("/", parts.Take(i + 2));
        }

        return "";
    }

    private static string ResolveAssetReference(
        string reference,
        string currentXmlPath,
        string teardownModRootPath,
        string teardownBuiltInRootPath,
        string expectedExtension,
        string levelXmlPath = null)
    {
        reference = NormalizeAssetPath(reference);
        if (string.IsNullOrWhiteSpace(reference))
            return "";

        if (!string.IsNullOrWhiteSpace(expectedExtension) &&
            string.IsNullOrWhiteSpace(Path.GetExtension(reference)))
            reference += expectedExtension;

        if (reference.StartsWith("BUILT-IN/", StringComparison.OrdinalIgnoreCase))
            return ResolveBuiltInAssetReference(reference, teardownModRootPath, teardownBuiltInRootPath);

        if (reference.StartsWith("MOD/", StringComparison.OrdinalIgnoreCase))
        {
            var relativeModPath = reference.Substring(4);
            var localAssetPath = CombineAssetPath(teardownModRootPath, relativeModPath);
            return ResolveExistingOrBuiltInFallback(localAssetPath, relativeModPath, teardownModRootPath, teardownBuiltInRootPath);
        }

        if (reference.StartsWith("LEVEL/", StringComparison.OrdinalIgnoreCase))
        {
            // LEVEL assets live beside the scene XML in its same-named directory.
            var levelFolder = Path.ChangeExtension(levelXmlPath ?? currentXmlPath, null);
            return CombineAssetPath(levelFolder, reference.Substring("LEVEL/".Length));
        }

        if (reference.StartsWith("Assets/", StringComparison.Ordinal))
        {
            var relativeToTeardownRoot = GetPathRelativeToRoot(reference, teardownModRootPath);
            return ResolveExistingOrBuiltInFallback(reference, relativeToTeardownRoot, teardownModRootPath, teardownBuiltInRootPath);
        }

        if (Path.IsPathRooted(reference))
            return NormalizeAssetPath(reference);

        var currentFolder = NormalizeAssetPath(Path.GetDirectoryName(currentXmlPath));
        var currentRelativePath = CombineAssetPath(currentFolder, reference);
        return ResolveExistingOrBuiltInFallback(currentRelativePath, reference, teardownModRootPath, teardownBuiltInRootPath);
    }

    private static string ResolveBuiltInAssetReference(string reference, string teardownModRootPath, string teardownBuiltInRootPath)
    {
        var relativeBuiltInPath = NormalizeAssetPath(reference)
            .Substring("BUILT-IN/".Length)
            .TrimStart('/');
        var localAssetPath = GetLocalBuiltInAssetPath(relativeBuiltInPath, teardownModRootPath);

        if (File.Exists(ToAbsolutePath(localAssetPath)))
            return localAssetPath;

        var absoluteBuiltInPath = TryResolveTeardownBuiltInAbsolutePath(relativeBuiltInPath, teardownBuiltInRootPath);
        if (string.IsNullOrWhiteSpace(absoluteBuiltInPath))
            return localAssetPath;

        return CopyBuiltInAssetToLocal(absoluteBuiltInPath, relativeBuiltInPath, teardownModRootPath);
    }

    private static string ResolveExistingOrBuiltInFallback(
        string localAssetPath,
        string fallbackRelativePath,
        string teardownModRootPath,
        string teardownBuiltInRootPath)
    {
        localAssetPath = NormalizeAssetPath(localAssetPath);
        if (File.Exists(ToAbsolutePath(localAssetPath)))
            return localAssetPath;

        var builtInAssetPath = TryCopyBuiltInAssetToLocal(fallbackRelativePath, teardownModRootPath, teardownBuiltInRootPath);
        return string.IsNullOrWhiteSpace(builtInAssetPath) ? localAssetPath : builtInAssetPath;
    }

    private static string TryCopyBuiltInAssetToLocal(
        string fallbackRelativePath,
        string teardownModRootPath,
        string teardownBuiltInRootPath)
    {
        foreach (var relativeBuiltInPath in GetBuiltInRelativePathCandidates(fallbackRelativePath))
        {
            var localAssetPath = GetLocalBuiltInAssetPath(relativeBuiltInPath, teardownModRootPath);
            if (File.Exists(ToAbsolutePath(localAssetPath)))
                return localAssetPath;

            var absoluteBuiltInPath = TryResolveTeardownBuiltInAbsolutePath(relativeBuiltInPath, teardownBuiltInRootPath);
            if (string.IsNullOrWhiteSpace(absoluteBuiltInPath))
                continue;

            return CopyBuiltInAssetToLocal(absoluteBuiltInPath, relativeBuiltInPath, teardownModRootPath);
        }

        return "";
    }

    private static string CopyBuiltInAssetToLocal(string absoluteBuiltInPath, string relativeBuiltInPath, string teardownModRootPath)
    {
        var localAssetPath = GetLocalBuiltInAssetPath(relativeBuiltInPath, teardownModRootPath);

        EnsureAssetFolder(Path.GetDirectoryName(localAssetPath));
        File.Copy(absoluteBuiltInPath, ToAbsolutePath(localAssetPath), true);
        AssetDatabase.ImportAsset(localAssetPath, ImportAssetOptions.ForceUpdate);
        return localAssetPath;
    }

    private static string GetLocalBuiltInAssetPath(string relativeBuiltInPath, string teardownModRootPath)
    {
        return CombineAssetPath(
            CombineAssetPath(teardownModRootPath, BuiltInAssetFolderName),
            NormalizeAssetPath(relativeBuiltInPath).TrimStart('/'));
    }

    private static IEnumerable<string> GetBuiltInRelativePathCandidates(string fallbackRelativePath)
    {
        var candidates = new List<string>();
        AddBuiltInRelativePathCandidate(candidates, fallbackRelativePath);

        for (var i = 0; i < candidates.Count; i++)
        {
            var candidate = candidates[i];
            if (candidate.StartsWith("BUILT-IN/", StringComparison.OrdinalIgnoreCase))
                AddBuiltInRelativePathCandidate(candidates, candidate.Substring("BUILT-IN/".Length));
            if (candidate.StartsWith("built-in/", StringComparison.OrdinalIgnoreCase))
                AddBuiltInRelativePathCandidate(candidates, candidate.Substring("built-in/".Length));
            if (candidate.StartsWith("MOD/", StringComparison.OrdinalIgnoreCase))
                AddBuiltInRelativePathCandidate(candidates, candidate.Substring("MOD/".Length));
            if (candidate.StartsWith("assets/", StringComparison.OrdinalIgnoreCase))
                AddBuiltInRelativePathCandidate(candidates, candidate.Substring("assets/".Length));
        }

        return candidates;
    }

    private static void AddBuiltInRelativePathCandidate(List<string> candidates, string value)
    {
        value = NormalizeAssetPath(value).TrimStart('/');
        if (string.IsNullOrWhiteSpace(value))
            return;

        if (candidates.Any(candidate => string.Equals(candidate, value, StringComparison.OrdinalIgnoreCase)))
            return;

        candidates.Add(value);
    }

    private static string GetPathRelativeToRoot(string path, string root)
    {
        path = NormalizeAssetPath(path);
        root = NormalizeAssetPath(root).TrimEnd('/');
        if (string.IsNullOrWhiteSpace(path) || string.IsNullOrWhiteSpace(root))
            return "";

        var rootPrefix = root + "/";
        return path.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase)
            ? path.Substring(rootPrefix.Length)
            : "";
    }

    internal static string TryResolveTeardownBuiltInAbsolutePath(string relativeBuiltInPath, string preferredBuiltInRootPath = "")
    {
        relativeBuiltInPath = NormalizeAssetPath(relativeBuiltInPath).TrimStart('/');
        if (string.IsNullOrWhiteSpace(relativeBuiltInPath))
            return "";

        foreach (var root in GetTeardownBuiltInRoots(preferredBuiltInRootPath))
        {
            var candidate = Path.Combine(ToAbsolutePath(root), relativeBuiltInPath).Replace('\\', '/');
            if (File.Exists(candidate))
                return candidate;
        }

        return "";
    }

    private static IEnumerable<string> GetTeardownBuiltInRoots(string preferredBuiltInRootPath)
    {
        var roots = new List<string>();
        AddTeardownBuiltInRoot(roots, preferredBuiltInRootPath);
        AddTeardownBuiltInRoot(roots, DefaultTeardownBuiltInRootPath);
        AddTeardownBuiltInRoot(roots, "C:/Program Files/Steam/steamapps/common/Teardown/data/built-in");

        var steamPath = Environment.GetEnvironmentVariable("STEAM");
        if (!string.IsNullOrWhiteSpace(steamPath))
            AddTeardownBuiltInRoot(roots, Path.Combine(steamPath, "steamapps/common/Teardown/data/built-in"));

        var steamLibrary = Environment.GetEnvironmentVariable("STEAMLIBRARY");
        if (!string.IsNullOrWhiteSpace(steamLibrary))
            AddTeardownBuiltInRoot(roots, Path.Combine(steamLibrary, "steamapps/common/Teardown/data/built-in"));

        return roots;
    }

    private static void AddTeardownBuiltInRoot(List<string> roots, string root)
    {
        root = NormalizeAssetPath(root).TrimEnd('/');
        if (string.IsNullOrWhiteSpace(root))
            return;

        if (roots.Any(existing => string.Equals(existing, root, StringComparison.OrdinalIgnoreCase)))
            return;

        roots.Add(root);
    }

    private static string NormalizeAssetPath(string path)
    {
        if (string.IsNullOrWhiteSpace(path))
            return "";

        path = path.Replace('\\', '/').Trim();
        if (Path.IsPathRooted(path))
        {
            var dataPath = Application.dataPath.Replace('\\', '/');
            if (path.StartsWith(dataPath, StringComparison.OrdinalIgnoreCase))
                return "Assets" + path.Substring(dataPath.Length);

            var projectRoot = Directory.GetParent(Application.dataPath).FullName.Replace('\\', '/');
            if (path.StartsWith(projectRoot, StringComparison.OrdinalIgnoreCase))
                return path.Substring(projectRoot.Length).TrimStart('/');
        }

        return path;
    }

    private static string ToAbsolutePath(string assetPath)
    {
        assetPath = NormalizeAssetPath(assetPath);
        if (!assetPath.StartsWith("Assets/", StringComparison.Ordinal))
            return assetPath;

        return Path.Combine(Application.dataPath, assetPath.Substring("Assets/".Length)).Replace('\\', '/');
    }

    private static string CombineAssetPath(string left, string right)
    {
        return NormalizeAssetPath(Path.Combine(left ?? "", right ?? ""));
    }

    private static void EnsureAssetFolder(string assetFolder)
    {
        assetFolder = NormalizeAssetPath(assetFolder);
        if (string.IsNullOrWhiteSpace(assetFolder) || AssetDatabase.IsValidFolder(assetFolder))
            return;

        var parent = NormalizeAssetPath(Path.GetDirectoryName(assetFolder));
        if (!AssetDatabase.IsValidFolder(parent))
            EnsureAssetFolder(parent);

        AssetDatabase.CreateFolder(parent, Path.GetFileName(assetFolder));
    }

    private static string SanitizeObjectName(string name)
    {
        if (string.IsNullOrWhiteSpace(name))
            return "Unnamed";

        return name.Replace("/", "_").Replace("\\", "_").Trim();
    }

    private static string SanitizeAssetFileName(string name)
    {
        if (string.IsNullOrWhiteSpace(name))
            return "Unnamed";

        var invalid = new HashSet<char>(Path.GetInvalidFileNameChars());
        var chars = name
            .Trim()
            .Select(c => invalid.Contains(c) || char.IsWhiteSpace(c) ? '_' : c)
            .ToArray();
        var result = new string(chars).Trim('_');
        return string.IsNullOrWhiteSpace(result) ? "Unnamed" : result;
    }

    private static string FormatFloatForAssetPath(float value)
    {
        return value.ToString("0.###", CultureInfo.InvariantCulture).Replace('.', 'p');
    }
}
#endif
