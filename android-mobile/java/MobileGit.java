import com.google.gson.*;
import org.eclipse.jgit.api.*;
import org.eclipse.jgit.lib.*;
import org.eclipse.jgit.diff.*;
import org.eclipse.jgit.transport.*;
import org.eclipse.jgit.treewalk.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;

/** JSON over stdin/stdout. Credentials never enter command arguments or repository config. */
public class MobileGit {
  static final Gson gson=new Gson(); static JsonObject input;
  static String arg(String key){return input.has(key)?input.get(key).getAsString():"";}
  static Map<String,Object> map(Object... values){Map<String,Object> out=new LinkedHashMap<>();for(int i=0;i<values.length;i+=2)out.put((String)values[i],values[i+1]);return out;}
  static CredentialsProvider credentials(){return new UsernamePasswordCredentialsProvider(arg("username"),arg("password"));}
  static void identity(Repository repository)throws Exception {StoredConfig c=repository.getConfig();c.setString("user",null,"name",arg("name"));c.setString("user",null,"email",arg("email"));c.save();}
  static List<String> paths(String key){List<String> paths=new ArrayList<>();for(JsonElement v:input.getAsJsonArray(key))paths.add(v.getAsString());return paths;}
  static Object run()throws Exception {
    File dir=new File(arg("dir"));String op=arg("operation");
    if(op.equals("init")){try(Git git=Git.init().setDirectory(dir).setInitialBranch("main").call()){identity(git.getRepository());var config=git.getRepository().getConfig();config.setBoolean("core",null,"autocrlf",false);config.save();}return map("initialized",true);}
    try(Git git=Git.open(dir)){
      Repository r=git.getRepository();
      switch(op){
        case "identity":identity(r);return map("saved",true);
        case "status":{
          Status s=git.status().call();List<Object> logs=new ArrayList<>();if(r.resolve("HEAD")!=null)for(var c:git.log().setMaxCount(20).call())logs.add(map("oid",c.name(),"message",c.getShortMessage(),"time",c.getCommitTime()));
          List<Object> remotes=new ArrayList<>();for(RemoteConfig c:git.remoteList().call())remotes.add(map("name",c.getName(),"urls",c.getURIs().stream().map(URIish::toString).toList()));
          return map("branch",r.getBranch(),"head",r.resolve("HEAD")==null?null:r.resolve("HEAD").name(),"state",r.getRepositoryState().name(),"added",s.getAdded(),"changed",s.getChanged(),"removed",s.getRemoved(),"modified",s.getModified(),"missing",s.getMissing(),"untracked",s.getUntracked(),"conflicts",s.getConflicting(),"clean",s.isClean(),"branches",git.branchList().call().stream().map(Ref::getName).toList(),"remotes",remotes,"log",logs,"identity",map("name",r.getConfig().getString("user",null,"name"),"email",r.getConfig().getString("user",null,"email")));
        }
        case "diff":{
          ByteArrayOutputStream bytes=new ByteArrayOutputStream();boolean[] truncated={false};OutputStream bounded=new OutputStream(){public void write(int value){if(bytes.size()<65536)bytes.write(value);else truncated[0]=true;}public void write(byte[] data,int off,int len){int take=Math.min(len,65536-bytes.size());if(take>0)bytes.write(data,off,take);if(take<len)truncated[0]=true;}};
          var command=git.diff().setOutputStream(bounded).setCached(input.has("staged")&&input.get("staged").getAsBoolean());if(!arg("path").isEmpty())command.setPathFilter(org.eclipse.jgit.treewalk.filter.PathFilter.create(arg("path")));command.call();return map("diff",bytes.toString(StandardCharsets.UTF_8),"truncated",truncated[0]);
        }
        case "stage":for(String p:paths("paths")){git.add().addFilepattern(p).call();git.add().setUpdate(true).addFilepattern(p).call();}return map("staged",true);
        case "unstage":if(r.resolve("HEAD")==null)throw new Exception("请先完成首次提交，再撤出暂存");else{var reset=git.reset();for(String p:paths("paths"))reset.addPath(p);reset.call();return map("unstaged",true);}
        case "commit":{var c=git.commit().setMessage(arg("message")).call();return map("oid",c.name());}
        case "branch":git.branchCreate().setName(arg("branch")).call();return map("created",true);
        case "checkout":git.checkout().setName(arg("branch")).call();return map("switched",true);
        case "merge":{r.writeOrigHead(r.resolve("HEAD"));var result=git.merge().include(r.resolve(arg("branch"))).call();return map("status",result.getMergeStatus().toString(),"successful",result.getMergeStatus().isSuccessful());}
        case "merge_continue":{if(r.getRepositoryState()!=RepositoryState.MERGING_RESOLVED)throw new Exception("请解决全部冲突并暂存后继续");return map("oid",git.commit().setMessage(arg("message")).call().name());}
        case "merge_abort":{ObjectId old=r.resolve("ORIG_HEAD");if(old==null)throw new Exception("没有可中止的合并");git.reset().setMode(ResetCommand.ResetType.HARD).setRef(old.name()).call();return map("aborted",true);}
        case "rebase":case "rebase_continue":case "rebase_abort":{var command=git.rebase();if(op.equals("rebase"))command.setUpstream(arg("branch"));else command.setOperation(op.endsWith("abort")?RebaseCommand.Operation.ABORT:RebaseCommand.Operation.CONTINUE);var result=command.call();return map("status",result.getStatus().toString(),"successful",result.getStatus().isSuccessful());}
        case "remote":{var c=r.getConfig();c.setString("remote",arg("remote"),"url",arg("url"));c.setString("remote",arg("remote"),"fetch","+refs/heads/*:refs/remotes/"+arg("remote")+"/*");c.save();return map("saved",true);}
        case "fetch":{git.fetch().setRemote(arg("remote")).setCredentialsProvider(credentials()).setTimeout(60).call();return map("fetched",true);}
        case "pull":{var result=git.pull().setRemote(arg("remote")).setRemoteBranchName(arg("branch")).setCredentialsProvider(credentials()).setTimeout(60).call();return map("successful",result.isSuccessful(),"merge",result.getMergeResult()==null?null:result.getMergeResult().getMergeStatus().toString());}
        case "push":{List<Object> updates=new ArrayList<>();for(PushResult result:git.push().setRemote(arg("remote")).setRefSpecs(new RefSpec("refs/heads/"+arg("branch")+":refs/heads/"+arg("branch"))).setCredentialsProvider(credentials()).setTimeout(60).call())for(RemoteRefUpdate update:result.getRemoteUpdates())updates.add(map("ref",update.getRemoteName(),"status",update.getStatus().name(),"message",update.getMessage()));return map("updates",updates);}
        default:throw new Exception("Unsupported operation");
      }
    }
  }
  public static void main(String[] args)throws Exception {
    System.setOut(new PrintStream(System.out,true,StandardCharsets.UTF_8));System.setErr(new PrintStream(System.err,true,StandardCharsets.UTF_8));
    try{byte[] bytes=System.in.readNBytes(65537);if(bytes.length>65536)throw new Exception("Input limit");input=JsonParser.parseString(new String(bytes,StandardCharsets.UTF_8)).getAsJsonObject();System.out.println(gson.toJson(map("ok",true,"value",run())));}
    catch(Exception e){System.out.println(gson.toJson(map("ok",false,"error",e.getMessage()==null?e.getClass().getSimpleName():e.getMessage())));System.exit(1);}
  }
}
