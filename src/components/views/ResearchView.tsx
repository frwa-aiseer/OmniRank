import React, { useState, useEffect, useCallback } from "react";
import { AlertCircle, X, Plus } from "lucide-react";
import { useApp } from "../../context/AppContext.tsx";
import { supabase } from "../../lib/supabase/client.ts";
import {
  ResearchProject,
  ResearchQuestion,
  ResearchSource,
  ResearchFinding,
  ContentBrief,
  ResearchMode,
  ResearchQuestionStatus,
  ResearchSourceClassification,
  ResearchFindingSupportStatus,
} from "../../types/research.ts";

const EMPTY_BRAND_ID = "00000000-0000-0000-0000-000000000000";

export function ResearchView() {
  const { currentBrand, currentOrg, currentUser, isLiveSupabase } = useApp();
  const currentBrandRole = currentUser?.brandRole;
  const currentOrgRole = currentUser?.orgRole;

  const [projects, setProjects] = useState<ResearchProject[]>([]);
  const [selectedProject, setSelectedProject] = useState<ResearchProject | null>(null);

  const [questions, setQuestions] = useState<ResearchQuestion[]>([]);
  const [sources, setSources] = useState<ResearchSource[]>([]);
  const [findings, setFindings] = useState<ResearchFinding[]>([]);
  const [brief, setBrief] = useState<ContentBrief | null>(null);

  const [loading, setLoading] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Modal / inline form states (no window.prompt / window.alert)
  const [showCreateProject, setShowCreateProject] = useState(false);
  const [newProjectTitle, setNewProjectTitle] = useState("");
  const [newProjectObjective, setNewProjectObjective] = useState("");
  const [newProjectMode, setNewProjectMode] = useState<ResearchMode>("standard");

  const [showAddQuestion, setShowAddQuestion] = useState(false);
  const [newQuestionText, setNewQuestionText] = useState("");
  const [editingQuestion, setEditingQuestion] = useState<ResearchQuestion | null>(null);
  const [editQuestionText, setEditQuestionText] = useState("");
  const [editQuestionStatus, setEditQuestionStatus] = useState<ResearchQuestionStatus>("pending");

  const [showAddSource, setShowAddSource] = useState(false);
  const [newSourceTitle, setNewSourceTitle] = useState("");
  const [newSourceUrl, setNewSourceUrl] = useState("");
  const [newSourceClassification, setNewSourceClassification] =
    useState<ResearchSourceClassification>("authoritative_external");

  const [showAddFinding, setShowAddFinding] = useState(false);
  const [newFindingText, setNewFindingText] = useState("");
  const [reviewingFinding, setReviewingFinding] = useState<ResearchFinding | null>(null);
  const [reviewFindingStatus, setReviewFindingStatus] = useState<ResearchFindingSupportStatus>("unsupported");
  const [reviewFindingScore, setReviewFindingScore] = useState("50");
  const [reviewFindingNotes, setReviewFindingNotes] = useState("");

  const [showEditBrief, setShowEditBrief] = useState(false);
  const [editBriefTitle, setEditBriefTitle] = useState("");
  const [editBriefAngle, setEditBriefAngle] = useState("");

  const [reviewingBriefStatus, setReviewingBriefStatus] = useState<string | null>(null);
  const [reviewBriefNotes, setReviewBriefNotes] = useState("");

  const fetchWithAuth = useCallback(
    async (url: string, options: RequestInit = {}) => {
      const { data: sessionData } = await supabase.auth.getSession();
      const isDemoMode = !isLiveSupabase || import.meta.env.VITE_DEMO_MODE === "true";
      let token = sessionData.session?.access_token;

      if (!token) {
        if (isDemoMode) {
          token = "demo-token";
        } else {
          throw new Error("Authentication required for live mode");
        }
      }

      const res = await fetch(url, {
        ...options,
        headers: { ...options.headers, Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || res.statusText);
      }
      return res;
    },
    [isLiveSupabase]
  );

  const loadProjects = useCallback(async () => {
    if (!currentBrand || currentBrand.id === EMPTY_BRAND_ID) {
      setProjects([]);
      return;
    }
    setErrorBanner(null);
    try {
      const res = await fetchWithAuth(`/api/research/${currentBrand.id}/projects`);
      const data = await res.json();
      if (Array.isArray(data)) setProjects(data);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to load research projects");
    }
  }, [currentBrand, fetchWithAuth]);

  useEffect(() => {
    setSelectedProject(null);
    loadProjects();
  }, [loadProjects]);

  const loadProjectDetails = async (project: ResearchProject) => {
    if (!currentBrand || currentBrand.id === EMPTY_BRAND_ID) return;
    setLoading(true);
    setErrorBanner(null);
    try {
      const [qRes, sRes, fRes, pRes] = await Promise.all([
        fetchWithAuth(`/api/research/${currentBrand.id}/projects/${project.id}/questions`),
        fetchWithAuth(`/api/research/${currentBrand.id}/projects/${project.id}/sources`),
        fetchWithAuth(`/api/research/${currentBrand.id}/projects/${project.id}/findings`),
        fetchWithAuth(`/api/research/${currentBrand.id}/projects/${project.id}`),
      ]);
      setQuestions(await qRes.json());
      setSources(await sRes.json());
      setFindings(await fRes.json());
      const pData = await pRes.json();
      setBrief(pData.brief || null);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to load project details");
    } finally {
      setLoading(false);
    }
  };

  const selectProject = (project: ResearchProject) => {
    setSelectedProject(project);
    loadProjectDetails(project);
  };

  const createManualProject = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!currentBrand || currentBrand.id === EMPTY_BRAND_ID || !currentOrg) return;
    const title = newProjectTitle.trim() || "Manual Research Project";
    const objective = newProjectObjective.trim() || "Explore topic and gather evidence";
    setErrorBanner(null);
    try {
      const res = await fetchWithAuth(`/api/research/${currentBrand.id}/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orgId: currentOrg.id,
          title,
          objective,
          mode: newProjectMode,
        }),
      });
      const p = await res.json();
      setProjects((prev) => [p, ...prev]);
      setShowCreateProject(false);
      setNewProjectTitle("");
      setNewProjectObjective("");
      setNewProjectMode("standard");
      selectProject(p);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to create research project");
    }
  };

  const prepareBrief = async () => {
    if (!currentBrand || !currentOrg || !selectedProject) return;
    setErrorBanner(null);
    try {
      const res = await fetchWithAuth(
        `/api/research/${currentBrand.id}/projects/${selectedProject.id}/brief/prepare`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orgId: currentOrg.id }),
        }
      );
      setBrief(await res.json());
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to prepare brief");
    }
  };

  const actionAddQuestion = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!currentBrand || !currentOrg || !selectedProject) return;
    const text = newQuestionText.trim();
    if (!text) return;
    setErrorBanner(null);
    try {
      const res = await fetchWithAuth(`/api/research/${currentBrand.id}/projects/${selectedProject.id}/questions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orgId: currentOrg.id, text }),
      });
      const created = await res.json();
      setQuestions((prev) => [...prev, created]);
      setNewQuestionText("");
      setShowAddQuestion(false);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to add question");
    }
  };

  const actionUpdateQuestion = async (q: ResearchQuestion, e?: React.FormEvent) => {
    e?.preventDefault();
    if (!currentBrand || !selectedProject) return;
    setErrorBanner(null);
    try {
      const res = await fetchWithAuth(
        `/api/research/${currentBrand.id}/projects/${selectedProject.id}/questions/${q.id}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            questionText: editQuestionText.trim() || q.questionText,
            status: editQuestionStatus || q.status,
          }),
        }
      );
      const updated = await res.json();
      setQuestions((prev) => prev.map((x) => (x.id === q.id ? updated : x)));
      setEditingQuestion(null);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to update question");
    }
  };

  const actionAddSource = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!currentBrand || !currentOrg || !selectedProject) return;
    const title = newSourceTitle.trim();
    if (!title) return;
    setErrorBanner(null);
    try {
      const res = await fetchWithAuth(`/api/research/${currentBrand.id}/projects/${selectedProject.id}/sources`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orgId: currentOrg.id,
          classification: newSourceClassification,
          title,
          url: newSourceUrl.trim() || undefined,
        }),
      });
      const created = await res.json();
      setSources((prev) => [...prev, created]);
      setNewSourceTitle("");
      setNewSourceUrl("");
      setShowAddSource(false);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to add source");
    }
  };

  const actionAddFinding = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!currentBrand || !currentOrg || !selectedProject) return;
    const text = newFindingText.trim();
    if (!text) return;
    setErrorBanner(null);
    try {
      const res = await fetchWithAuth(`/api/research/${currentBrand.id}/projects/${selectedProject.id}/findings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orgId: currentOrg.id, text, sourceRefs: [] }),
      });
      const created = await res.json();
      setFindings((prev) => [...prev, created]);
      setNewFindingText("");
      setShowAddFinding(false);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to add finding");
    }
  };

  const actionReviewFinding = async (f: ResearchFinding, e?: React.FormEvent) => {
    e?.preventDefault();
    if (!currentBrand || !selectedProject) return;
    setErrorBanner(null);
    try {
      await fetchWithAuth(
        `/api/research/${currentBrand.id}/projects/${selectedProject.id}/findings/${f.id}/review`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            supportStatus: reviewFindingStatus,
            confidenceScore: parseInt(reviewFindingScore || "0", 10),
            notes: reviewFindingNotes,
          }),
        }
      );
      setReviewingFinding(null);
      loadProjectDetails(selectedProject);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to review finding");
    }
  };

  const actionEditBrief = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!currentBrand || !currentOrg || !selectedProject || !brief) return;
    const title = editBriefTitle.trim();
    if (!title) return;
    setErrorBanner(null);
    try {
      const res = await fetchWithAuth(`/api/research/${currentBrand.id}/projects/${selectedProject.id}/brief`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orgId: currentOrg.id,
          title,
          angle: editBriefAngle.trim() || brief.angle,
          status: brief.status,
        }),
      });
      setBrief(await res.json());
      setShowEditBrief(false);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to update brief");
    }
  };

  const actionReviewBrief = async (newStatus: string, notes?: string) => {
    if (!currentBrand || !selectedProject || !brief) return;
    setErrorBanner(null);
    try {
      await fetchWithAuth(
        `/api/research/${currentBrand.id}/projects/${selectedProject.id}/brief/${brief.id}/review`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: newStatus, notes: notes ?? reviewBriefNotes }),
        }
      );
      setReviewingBriefStatus(null);
      setReviewBriefNotes("");
      loadProjectDetails(selectedProject);
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to review brief");
    }
  };

  const isOrgAdmin = currentOrgRole === "admin" || currentOrgRole === "owner";
  const canWrite = currentBrandRole === "writer" || currentBrandRole === "strategist" || isOrgAdmin;
  const canReview = currentBrandRole === "reviewer" || currentBrandRole === "strategist" || isOrgAdmin;
  const canApprove = currentBrandRole === "strategist" || isOrgAdmin;

  const renderErrorBanner = () =>
    errorBanner ? (
      <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-sm flex items-start justify-between gap-3">
        <div className="flex items-start gap-2">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-rose-600" />
          <span>{errorBanner}</span>
        </div>
        <button
          onClick={() => setErrorBanner(null)}
          className="text-rose-500 hover:text-rose-700 shrink-0 cursor-pointer"
          aria-label="Dismiss error"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    ) : null;

  if (!selectedProject) {
    return (
      <div className="p-6 max-w-7xl mx-auto space-y-6">
        <div className="flex justify-between items-center">
          <h1 className="text-2xl font-bold text-gray-900">Research Projects</h1>
          {canWrite && (
            <button
              onClick={() => setShowCreateProject(true)}
              className="inline-flex items-center gap-1.5 bg-indigo-600 text-white px-4 py-2 rounded shadow text-sm font-medium hover:bg-indigo-700 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              New Manual Project
            </button>
          )}
        </div>

        {renderErrorBanner()}

        {showCreateProject && (
          <form
            onSubmit={createManualProject}
            className="p-5 bg-white rounded-xl border border-neutral-200 shadow-sm space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-neutral-900">Create Research Project</h2>
              <button
                type="button"
                onClick={() => setShowCreateProject(false)}
                className="text-neutral-400 hover:text-neutral-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="text-xs font-medium text-neutral-700">Project Title *</label>
                <input
                  type="text"
                  value={newProjectTitle}
                  onChange={(e) => setNewProjectTitle(e.target.value)}
                  placeholder="e.g. Zero-Trust Cloud Migration Benchmarks"
                  className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-neutral-700">Research Mode</label>
                <select
                  value={newProjectMode}
                  onChange={(e) => setNewProjectMode(e.target.value as ResearchMode)}
                  className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                >
                  <option value="fast">Fast (Brand-only sources)</option>
                  <option value="standard">Standard (Balanced verification)</option>
                  <option value="deep">Deep (Multi-source verification)</option>
                </select>
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-neutral-700">Objective</label>
              <textarea
                value={newProjectObjective}
                onChange={(e) => setNewProjectObjective(e.target.value)}
                placeholder="Describe what evidence and questions this research project should answer..."
                rows={2}
                className="w-full px-3 py-2 text-sm border border-neutral-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateProject(false)}
                className="px-3 py-1.5 text-sm border border-neutral-300 text-neutral-700 rounded-lg hover:bg-neutral-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 text-sm bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 font-medium cursor-pointer"
              >
                Create Project
              </button>
            </div>
          </form>
        )}

        <div className="grid gap-4">
          {projects.map((p) => (
            <div
              key={p.id}
              className="p-4 bg-white rounded shadow cursor-pointer hover:bg-gray-50 border"
              onClick={() => selectProject(p)}
            >
              <h3 className="font-semibold text-lg">{p.title}</h3>
              <p className="text-sm text-gray-600 mt-1">{p.objective}</p>
              <div className="flex gap-2 mt-3 text-xs">
                <span className="px-2 py-1 bg-indigo-50 text-indigo-700 rounded-md">Mode: {p.mode}</span>
                <span className="px-2 py-1 bg-neutral-100 text-neutral-700 rounded-md capitalize">{p.status}</span>
              </div>
            </div>
          ))}
          {projects.length === 0 && (
            <p className="text-gray-500 text-center py-10 bg-white rounded border border-dashed">
              No research projects found.
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="h-[calc(100vh-4rem)] flex flex-col">
      <div className="p-4 border-b bg-white flex justify-between items-center shrink-0">
        <div>
          <button
            onClick={() => setSelectedProject(null)}
            className="text-sm text-indigo-600 hover:underline mr-4 font-medium cursor-pointer"
          >
            &larr; Back to Projects
          </button>
          <span className="font-semibold text-lg text-neutral-900">{selectedProject.title}</span>
          {loading && <span className="ml-3 text-xs text-neutral-400">Syncing…</span>}
        </div>
        <div className="space-x-2">
          {canWrite && (
            <button
              onClick={prepareBrief}
              className="px-3 py-1.5 bg-indigo-600 text-white rounded text-sm hover:bg-indigo-700 cursor-pointer"
            >
              Prepare Brief
            </button>
          )}
        </div>
      </div>

      {errorBanner && <div className="px-4 pt-3 shrink-0">{renderErrorBanner()}</div>}

      <div className="flex-1 flex overflow-hidden">
        {/* LEFT: Questions */}
        <div className="w-1/3 border-r bg-neutral-50 overflow-y-auto p-4 flex flex-col gap-4">
          <div className="flex justify-between items-center">
            <h2 className="font-semibold text-neutral-900">Questions &amp; Plan</h2>
            {canWrite && (
              <button
                onClick={() => setShowAddQuestion((v) => !v)}
                className="text-xs text-indigo-600 hover:underline cursor-pointer"
              >
                + Add
              </button>
            )}
          </div>

          {showAddQuestion && (
            <form onSubmit={actionAddQuestion} className="p-3 bg-white rounded border border-indigo-200 space-y-2">
              <input
                type="text"
                value={newQuestionText}
                onChange={(e) => setNewQuestionText(e.target.value)}
                placeholder="Enter research question..."
                className="w-full px-2.5 py-1.5 text-sm border border-neutral-300 rounded focus:outline-none focus:ring-2 focus:ring-indigo-500"
                required
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddQuestion(false)}
                  className="text-xs px-2 py-1 text-neutral-600 hover:underline cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="text-xs px-2.5 py-1 bg-indigo-600 text-white rounded hover:bg-indigo-700 cursor-pointer"
                >
                  Save
                </button>
              </div>
            </form>
          )}

          {questions.map((q) => (
            <div key={q.id} className="p-3 bg-white rounded shadow-sm border border-neutral-200 text-sm">
              {editingQuestion?.id === q.id ? (
                <form onSubmit={(e) => actionUpdateQuestion(q, e)} className="space-y-2">
                  <input
                    type="text"
                    value={editQuestionText}
                    onChange={(e) => setEditQuestionText(e.target.value)}
                    className="w-full px-2 py-1 text-sm border border-neutral-300 rounded"
                    required
                  />
                  <select
                    value={editQuestionStatus}
                    onChange={(e) => setEditQuestionStatus(e.target.value as ResearchQuestionStatus)}
                    className="w-full px-2 py-1 text-xs border border-neutral-300 rounded"
                  >
                    <option value="pending">pending</option>
                    <option value="answered">answered</option>
                    <option value="needs_more_research">needs_more_research</option>
                    <option value="not_answerable">not_answerable</option>
                  </select>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingQuestion(null)}
                      className="text-xs text-neutral-500 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="text-xs px-2.5 py-1 bg-indigo-600 text-white rounded cursor-pointer"
                    >
                      Save
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <p className="font-medium text-neutral-800">{q.questionText}</p>
                  <div className="mt-2 flex justify-between text-xs text-neutral-500 capitalize">
                    <span>
                      {q.status.replace(/_/g, " ")} • {q.originType}
                    </span>
                    {canWrite && (
                      <button
                        onClick={() => {
                          setEditingQuestion(q);
                          setEditQuestionText(q.questionText);
                          setEditQuestionStatus(q.status);
                        }}
                        className="text-indigo-500 hover:underline cursor-pointer"
                      >
                        Update
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          ))}
          {questions.length === 0 && <div className="text-sm text-neutral-500">No questions mapped yet.</div>}
        </div>

        {/* CENTER: Findings & Brief */}
        <div className="w-1/3 border-r bg-white overflow-y-auto p-4 flex flex-col gap-4">
          <div className="flex justify-between items-center">
            <h2 className="font-semibold text-neutral-900">Findings &amp; Content Brief</h2>
            {canWrite && (
              <button
                onClick={() => setShowAddFinding((v) => !v)}
                className="text-xs text-indigo-600 hover:underline cursor-pointer"
              >
                + Add Finding
              </button>
            )}
          </div>

          {brief ? (
            <div className="p-4 bg-indigo-50 rounded border border-indigo-100 text-sm relative group">
              {canWrite && !showEditBrief && (
                <button
                  onClick={() => {
                    setEditBriefTitle(brief.title);
                    setEditBriefAngle(brief.angle);
                    setShowEditBrief(true);
                  }}
                  className="absolute top-2 right-2 text-xs bg-white text-indigo-600 px-2 py-1 rounded shadow-sm border cursor-pointer"
                >
                  Edit Brief
                </button>
              )}

              {showEditBrief ? (
                <form onSubmit={actionEditBrief} className="space-y-2">
                  <h3 className="font-bold text-indigo-900">Edit Content Brief</h3>
                  <input
                    type="text"
                    value={editBriefTitle}
                    onChange={(e) => setEditBriefTitle(e.target.value)}
                    placeholder="Title"
                    className="w-full px-2 py-1 text-sm bg-white border border-indigo-200 rounded"
                    required
                  />
                  <textarea
                    value={editBriefAngle}
                    onChange={(e) => setEditBriefAngle(e.target.value)}
                    placeholder="Angle"
                    rows={2}
                    className="w-full px-2 py-1 text-sm bg-white border border-indigo-200 rounded"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowEditBrief(false)}
                      className="text-xs text-neutral-600 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="text-xs px-2.5 py-1 bg-indigo-600 text-white rounded cursor-pointer"
                    >
                      Save
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <h3 className="font-bold text-indigo-900 mb-2">Draft Content Brief</h3>
                  <div className="space-y-2">
                    <p>
                      <span className="font-semibold">Status:</span> {brief.status}
                    </p>
                    <p>
                      <span className="font-semibold">Title:</span> {brief.title}
                    </p>
                    <p>
                      <span className="font-semibold">Angle:</span> {brief.angle}
                    </p>
                    <p>
                      <span className="font-semibold">Target Keyword:</span> {brief.targetKeyword || "None"}
                    </p>
                    <div>
                      <span className="font-semibold">Outline:</span>
                      <ul className="list-disc pl-4 mt-1">
                        {brief.outline?.map((item: any, i: number) => (
                          <li key={i}>{item.heading}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                  {reviewingBriefStatus ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        actionReviewBrief(reviewingBriefStatus, reviewBriefNotes);
                      }}
                      className="mt-3 border-t border-indigo-200 pt-3 space-y-2"
                    >
                      <input
                        type="text"
                        value={reviewBriefNotes}
                        onChange={(e) => setReviewBriefNotes(e.target.value)}
                        placeholder={`Notes for ${reviewingBriefStatus}...`}
                        className="w-full px-2 py-1 text-xs bg-white border border-indigo-200 rounded"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setReviewingBriefStatus(null)}
                          className="text-xs text-neutral-600 cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="text-xs px-3 py-1 bg-indigo-600 text-white rounded cursor-pointer capitalize"
                        >
                          Confirm {reviewingBriefStatus}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="mt-3 flex gap-2 border-t border-indigo-200 pt-3">
                      {canReview && (
                        <button
                          onClick={() => setReviewingBriefStatus("review")}
                          className="text-xs bg-white border border-neutral-300 text-neutral-700 px-3 py-1 rounded cursor-pointer"
                        >
                          Set Review
                        </button>
                      )}
                      {canApprove && (
                        <button
                          onClick={() => setReviewingBriefStatus("approved")}
                          className="text-xs bg-indigo-600 text-white px-3 py-1 rounded cursor-pointer"
                        >
                          Approve
                        </button>
                      )}
                      {canApprove && (
                        <button
                          onClick={() => setReviewingBriefStatus("rejected")}
                          className="text-xs bg-rose-600 text-white px-3 py-1 rounded cursor-pointer"
                        >
                          Reject
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="p-4 bg-neutral-50 border border-dashed rounded text-sm text-neutral-500 text-center">
              No brief generated yet.
            </div>
          )}

          {showAddFinding && (
            <form onSubmit={actionAddFinding} className="p-3 bg-neutral-50 rounded border border-indigo-200 space-y-2">
              <textarea
                value={newFindingText}
                onChange={(e) => setNewFindingText(e.target.value)}
                placeholder="Enter finding text..."
                rows={2}
                className="w-full px-2.5 py-1.5 text-sm bg-white border border-neutral-300 rounded"
                required
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddFinding(false)}
                  className="text-xs text-neutral-600 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="text-xs px-2.5 py-1 bg-indigo-600 text-white rounded cursor-pointer"
                >
                  Save Finding
                </button>
              </div>
            </form>
          )}

          <h3 className="font-semibold text-neutral-700 mt-4">Findings</h3>
          {findings.map((f) => (
            <div
              key={f.id}
              className={`p-3 rounded border text-sm relative group ${
                f.supportStatus === "unsupported"
                  ? "bg-rose-50 border-rose-200"
                  : "bg-white border-neutral-200 shadow-sm"
              }`}
            >
              {reviewingFinding?.id === f.id ? (
                <form onSubmit={(e) => actionReviewFinding(f, e)} className="space-y-2">
                  <select
                    value={reviewFindingStatus}
                    onChange={(e) => setReviewFindingStatus(e.target.value as ResearchFindingSupportStatus)}
                    className="w-full px-2 py-1 text-xs bg-white border border-neutral-300 rounded"
                  >
                    <option value="supported">supported</option>
                    <option value="partially_supported">partially_supported</option>
                    <option value="unsupported">unsupported</option>
                    <option value="conflicting">conflicting</option>
                  </select>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={reviewFindingScore}
                    onChange={(e) => setReviewFindingScore(e.target.value)}
                    placeholder="Confidence (0-100)"
                    className="w-full px-2 py-1 text-xs bg-white border border-neutral-300 rounded"
                  />
                  <input
                    type="text"
                    value={reviewFindingNotes}
                    onChange={(e) => setReviewFindingNotes(e.target.value)}
                    placeholder="Provenance notes"
                    className="w-full px-2 py-1 text-xs bg-white border border-neutral-300 rounded"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setReviewingFinding(null)}
                      className="text-xs text-neutral-500 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="text-xs px-2.5 py-1 bg-indigo-600 text-white rounded cursor-pointer"
                    >
                      Save Review
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  {canReview && (
                    <button
                      onClick={() => {
                        setReviewingFinding(f);
                        setReviewFindingStatus(f.supportStatus);
                        setReviewFindingScore(String(f.confidenceScore));
                        setReviewFindingNotes(f.provenanceNotes || "");
                      }}
                      className="absolute top-2 right-2 text-xs bg-white border shadow-sm px-2 py-1 rounded cursor-pointer"
                    >
                      Review
                    </button>
                  )}
                  <p className="font-medium text-neutral-800 pr-16">{f.findingText}</p>
                  <div className="mt-2 text-xs text-neutral-500 capitalize">
                    Status: {f.supportStatus.replace("_", " ")} • Score: {f.confidenceScore}
                  </div>
                </>
              )}
            </div>
          ))}
        </div>

        {/* RIGHT: Evidence */}
        <div className="w-1/3 bg-neutral-50 overflow-y-auto p-4 flex flex-col gap-4">
          <div className="flex justify-between items-center">
            <h2 className="font-semibold text-neutral-900">Sources &amp; Evidence</h2>
            {canWrite && (
              <button
                onClick={() => setShowAddSource((v) => !v)}
                className="text-xs text-indigo-600 hover:underline cursor-pointer"
              >
                + Add Source
              </button>
            )}
          </div>

          {showAddSource && (
            <form onSubmit={actionAddSource} className="p-3 bg-white rounded border border-indigo-200 space-y-2">
              <input
                type="text"
                value={newSourceTitle}
                onChange={(e) => setNewSourceTitle(e.target.value)}
                placeholder="Source title *"
                className="w-full px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
                required
              />
              <input
                type="url"
                value={newSourceUrl}
                onChange={(e) => setNewSourceUrl(e.target.value)}
                placeholder="Source URL (optional)"
                className="w-full px-2.5 py-1.5 text-sm border border-neutral-300 rounded"
              />
              <select
                value={newSourceClassification}
                onChange={(e) => setNewSourceClassification(e.target.value as ResearchSourceClassification)}
                className="w-full px-2.5 py-1.5 text-xs border border-neutral-300 rounded"
              >
                <option value="brand">brand</option>
                <option value="primary">primary</option>
                <option value="authoritative_external">authoritative_external</option>
                <option value="competitor">competitor</option>
                <option value="search_result">search_result</option>
                <option value="weak">weak</option>
              </select>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddSource(false)}
                  className="text-xs text-neutral-600 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="text-xs px-2.5 py-1 bg-indigo-600 text-white rounded cursor-pointer"
                >
                  Add Source
                </button>
              </div>
            </form>
          )}

          {sources.map((s) => (
            <div key={s.id} className="p-3 bg-white rounded shadow-sm border border-neutral-200 text-sm">
              <h4 className="font-medium text-neutral-800">{s.title}</h4>
              {s.url && (
                <a
                  href={s.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-indigo-600 hover:underline block mt-1 truncate"
                >
                  {s.url}
                </a>
              )}
              <div className="mt-2 text-[11px] px-2 py-0.5 bg-neutral-100 text-neutral-600 inline-block rounded capitalize">
                {s.classification.replace("_", " ")}
              </div>
            </div>
          ))}
          {sources.length === 0 && <div className="text-sm text-neutral-500">No sources collected yet.</div>}
        </div>
      </div>
    </div>
  );
}
